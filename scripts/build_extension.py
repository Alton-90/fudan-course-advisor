"""
生成浏览器扩展 PNG 图标并将 extension/ 目录打包为可直接分发/加载的 ZIP 文件。
"""

import math
import struct
import zipfile
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXT_DIR = ROOT / "extension"
DIST_DIR = ROOT / "dist"


def make_png(size: int, out_path: Path) -> None:
    """使用标准库生成复旦蓝圆角渐变 PNG 图标。"""
    rows = []
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            r = size * 0.22
            dx = max(r - x, 0.0, x - (size - 1 - r))
            dy = max(r - y, 0.0, y - (size - 1 - r))
            if math.hypot(dx, dy) > r:
                row.extend((0, 0, 0, 0))
                continue
            t = (x + y) / (2.0 * max(1, size - 1))
            red = int(30 + (37 - 30) * t)
            green = int(58 + (99 - 58) * t)
            blue = int(138 + (235 - 138) * t)
            nx = x / size
            ny = y / size
            in_f = (
                (0.28 <= nx <= 0.42 and 0.22 <= ny <= 0.78)
                or (0.28 <= nx <= 0.72 and 0.22 <= ny <= 0.35)
                or (0.28 <= nx <= 0.64 and 0.45 <= ny <= 0.57)
            )
            if in_f:
                row.extend((255, 255, 255, 255))
            else:
                row.extend((red, green, blue, 255))
        rows.append(bytes(row))

    raw = b"".join(rows)

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(raw, 9))
    png += chunk(b"IEND", b"")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(png)


def build_zip(out_zip: Path) -> None:
    """将 extension/ 下所有文件打包为 ZIP（解压后根目录直接包含 manifest.json）。"""
    out_zip.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for file_path in sorted(EXT_DIR.rglob("*")):
            if file_path.is_file():
                arcname = file_path.relative_to(EXT_DIR).as_posix()
                zf.write(file_path, arcname)


def main() -> None:
    icons_dir = EXT_DIR / "icons"
    for sz in (16, 48, 128):
        make_png(sz, icons_dir / f"icon{sz}.png")
    out_zip = DIST_DIR / "fudan-course-advisor-extension.zip"
    build_zip(out_zip)
    print(f"图标已生成: {[p.name for p in sorted(icons_dir.glob('*.png'))]}")
    print(f"扩展压缩包已生成: {out_zip} ({out_zip.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
