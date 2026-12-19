"""Extract Word body text and optionally extract referenced inline pictures in order."""
import json
import posixpath
import re
import sys
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

MAX_XML = 12 * 1024 * 1024
MAX_TEXT = 160_000
MAX_MEDIA = 24 * 1024 * 1024
NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
REL = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
VML = "{urn:schemas-microsoft-com:vml}"


def xml(archive, name):
    info = archive.getinfo(name)
    if info.file_size > MAX_XML:
        raise ValueError("DOCX 正文或关系 XML 超过 12 MiB")
    data = archive.read(info)
    if b"<!DOCTYPE" in data.upper() or b"<!ENTITY" in data.upper():
        raise ValueError("DOCX XML 含不支持的实体声明")
    return ET.fromstring(data)


def paragraph_text(p):
    parts = []
    for node in p.iter():
        if node.tag == NS + "t":
            parts.append(node.text or "")
        elif node.tag in (NS + "br", NS + "cr"):
            parts.append("\n")
        elif node.tag == NS + "tab":
            parts.append("\t")
    return "".join(parts).strip()


def read_document(path, assets=None):
    with ZipFile(path) as archive:
        root = xml(archive, "word/document.xml")
        paragraphs = list(root.iter(NS + "p"))
        lines = [paragraph_text(p) for p in paragraphs]
        text = "\n\n".join(line for line in lines if line)
        if not text or len(text) > MAX_TEXT:
            raise ValueError("请提供含有可读取正文且不超过 16 万字的 DOCX")
        if assets is None:
            return text
        relation_path = "word/_rels/document.xml.rels"
        try:
            rels = {x.get("Id"):x for x in xml(archive, relation_path)}
        except KeyError:
            rels = {}
        dest = Path(assets)
        dest.mkdir(mode=0o700)
        pictures = []
        total = 0
        for i,p in enumerate(paragraphs):
            # Word may include a VML fallback for an identical DrawingML item.
            drawing = list(p.iter(A + "blip")) or list(p.iter(VML + "imagedata"))
            for item in drawing:
                rid = item.get(REL + "embed") or item.get(REL + "id") or item.get(REL + "link")
                if not rid:
                    continue
                relation = rels.get(rid)
                if relation is None or relation.get("TargetMode") == "External":
                    raise ValueError("Word 中有缺失或外链图片，请先嵌入原文件再导入")
                target = posixpath.normpath(posixpath.join("word",relation.get("Target","")))
                if not target.startswith("word/media/") or target not in archive.namelist():
                    raise ValueError("Word 图片路径无效")
                info = archive.getinfo(target)
                total += info.file_size
                if total > MAX_MEDIA or len(pictures) >= 100:
                    raise ValueError("Word 正文图片过多或解压后超过 24 MiB")
                data = archive.read(info)
                ext = "png" if data.startswith(b"\x89PNG\r\n\x1a\n") else "jpg" if data.startswith(b"\xff\xd8\xff") else None
                if not ext:
                    raise ValueError("暂只支持 Word 正文里的 PNG/JPEG 图片，请先转换后导入")
                pid = f"word-{len(pictures)+1:03d}"
                file = pid + "." + ext
                with (dest / file).open("xb") as out:
                    out.write(data)
                following = lines[i+1] if len(lines)>i+1 else ""
                caption = following if len(following)<=400 and re.match(r"^(图|Figure|Fig\.?)\s*\d",following,re.I) else ""
                pictures.append({
                    "id":pid, "file":file, "paragraph":i+1, "caption":caption,
                    "nearby": " / ".join(x[:180] for x in lines[max(0,i-1):i+3] if x)[:500],
                })
        return {"text":text,"images":pictures}


if __name__ == "__main__":
    try:
        result = read_document(sys.argv[1], sys.argv[2] if len(sys.argv)>2 else None)
        sys.stdout.buffer.write((json.dumps(result,ensure_ascii=False) if isinstance(result,dict) else result).encode("utf-8"))
    except (ValueError, KeyError, OSError, RuntimeError, ET.ParseError) as exc:
        sys.exit(str(exc))
    except Exception:
        sys.exit("文件不是可读取的 DOCX 压缩包")
