"""Create a stable ZIP for the unpacked extension or locally signed app."""
from pathlib import Path
from stat import S_IFREG
import sys
import zipfile

root = Path(sys.argv[1])
with zipfile.ZipFile(sys.argv[2], 'w', compression=zipfile.ZIP_DEFLATED) as archive:
    for file in sorted(root.rglob('*')):
        if file.is_symlink():
            raise ValueError(f'Unexpected link in package: {file.name}')
        if not file.is_file():
            continue
        item = zipfile.ZipInfo(file.relative_to(root.parent).as_posix())
        item.create_system = 3
        mode = 0o755 if file.stat().st_mode & 0o111 else 0o644
        item.external_attr = (S_IFREG | mode) << 16
        archive.writestr(item, file.read_bytes(), compress_type=zipfile.ZIP_DEFLATED)
