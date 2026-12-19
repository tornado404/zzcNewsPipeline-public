import { readFile } from "node:fs/promises";
import path from "node:path";

// Build text and anchors together so a literal caption such as "<A>" has
// the same length when pasted and when we inspect later image positions.
export async function inlineLayout(editor, paragraphs, images, render) {
  const blocks = [];
  const indexes = [];
  for (let i = 0; i <= paragraphs.length; i++) {
    if (i) blocks.push(render ? render([paragraphs[i - 1]]) : paragraphs[i - 1]);
    for (const item of images.filter(x => x.after === i)) {
      indexes.push(blocks.length);
      if (!item.caption) continue;
      const caption = item.caption;
      blocks.push(render
        ? "<p>" + caption.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") + "</p>"
        : caption);
    }
  }
  const offsets = await editor.evaluate((_, { blocks, indexes, html }) => {
    const lengths = [0];
    const template = document.createElement("template");
    for (const block of blocks) {
      if (html) template.innerHTML = block;
      const text = html ? template.content.textContent : block;
      lengths.push(lengths.at(-1) + text.normalize("NFC").replace(/[\s\u200b\ufeff]/g, "").length);
    }
    return indexes.map(i => lengths[i]);
  }, { blocks, indexes, html: !!render });
  return { offsets, blocks };
}

export async function inlineOffsets(editor, paragraphs, images) {
  return (await inlineLayout(editor, paragraphs, images)).offsets;
}

async function inspect(editor) {
  return editor.evaluate(el=>{
    if (el.querySelector("video,figure:not(:has(img))")) throw Error("发现未审阅的媒体");
    const items=[];
    for(const img of el.querySelectorAll("img")){
      // Toutiao keeps the same upload in a transient preview and a pgc-img.
      if(img.closest(".img-loading-container") &&
        [...el.querySelectorAll(".pgc-img img")].some(x=>x!==img && x.src===img.src)) continue;
      const range=document.createRange();
      range.selectNodeContents(el);
      range.setEndBefore(img);
      const offset=range.toString().normalize("NFC").replace(/[\s\u200b\ufeff]/g,"").length;
      let key="";
      if(img.complete && img.naturalWidth) {
        const src=img.currentSrc||img.src;
        if(/^https:\/\/pbs\.twimg\.com\/media\//.test(src))
          key=src.split("?")[0].replace(/\.(png|jpg|jpeg|webp)$/i,"");
        else if(/^https:\/\/.*\.toutiao(img)?\.com\//.test(src))
          key=src.split(/[?~]/)[0];
        else if(["localhost","127.0.0.1"].includes(location.hostname)&&src.startsWith("blob:"))
          key=src;
      }
      items.push({key,offset});
    }
    return items;
  });
}

function matches(items,offsets,keys) {
  return !!keys && items.length===offsets.length && keys.length===items.length &&
    items.every(({key,offset},i)=>key && key===keys[i] && offset===offsets[i]);
}

export async function verifyInline(editor,offsets,keys) {
  if(!matches(await inspect(editor),offsets,keys))
    throw Error("正文图片数量、顺序、位置或内容与预览不符，已停止提交");
}

async function pasteImage(editor,imagePath,offset) {
  const bytes=await readFile(imagePath);
  await editor.focus();
  await editor.evaluate((el,{data,name,type,offset})=>{
    const selection=getSelection();
    if(offset===0) selection.collapse(el,0);
    else {
      const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
      let size=0,node;
      while((node=walker.nextNode())){
        size+=node.data.normalize("NFC").replace(/[\s\u200b\ufeff]/g,"").length;
        if(size>=offset)break;
      }
      if(!node||size!==offset)throw Error("无法定位正文配图对应的段尾");
      selection.collapse(node,node.length);
    }
    const file=new File([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],name,{type});
    const clipboardData=new DataTransfer();
    clipboardData.items.add(file);
    el.dispatchEvent(new ClipboardEvent("paste",{clipboardData,bubbles:true,cancelable:true}));
  },{data:bytes.toString("base64"),name:path.basename(imagePath),type:imagePath.endsWith(".png")?"image/png":"image/jpeg",offset});
}

// Insert backwards so earlier anchors don't move. Accept exactly one new,
// uploaded media key at the requested offset and preserve all previous keys.
export async function insertInline(editor,images,offsets) {
  if (images.length!==offsets.length || (await inspect(editor)).length)
    throw Error("正文配图与空白编辑器不符，已停止填写");
  const keys=[];
  for(let i=images.length-1;i>=0;i--){
    await pasteImage(editor,images[i].imagePath,offsets[i]);
    let last;
    for(let attempt=0;attempt<80;attempt++){
      const items=await inspect(editor);
      const key=items[0]?.key;
      if(key && !keys.includes(key) && matches(items,offsets.slice(i),[key,...keys])){
        if(last===key){ keys.unshift(key); break; }
        last=key;
      } else last=null;
      await editor.page().waitForTimeout(300);
    }
    if(keys.length!==images.length-i)
      throw Error("第 "+(i+1)+" 张正文图未能核实上传和位置，已停止填写");
  }
  return keys;
}
