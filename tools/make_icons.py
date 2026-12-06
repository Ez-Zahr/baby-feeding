"""Draws the app icons (a crescent moon with a sparkle on terracotta) into ../icons.

Pure Python, no dependencies: shapes are rasterised with 4x4 supersampling
and written as PNG with zlib. Run from anywhere:  python tools/make_icons.py
The moon and sparkle match the inline SVG logo in index.html (100x100 box).
"""
import math
import os
import struct
import zlib

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "icons")
SS = 4  # supersampling per axis

BG_TOP = (230, 141, 99)      # terracotta, lighter at the top
BG_BOTTOM = (200, 99, 60)
FG = (255, 247, 238)         # warm cream

# Logo geometry in the 100x100 box (same as index.html)
MOON = (48, 52, 36)          # cx, cy, r
CUT = (66, 38, 27)           # circle removed from the moon
STAR = [(70, 22), (73.2, 32.8), (84, 36), (73.2, 39.2), (70, 50),
        (66.8, 39.2), (56, 36), (66.8, 32.8)]
LOGO_BOX = (12, 16, 84, 88)  # x0, y0, x1, y1 of the drawn shapes


def coverage(size, inside, box):
    """Fraction of each pixel where inside(x, y) holds, within box."""
    cov = [[0.0] * size for _ in range(size)]
    x0, y0, x1, y1 = (max(0, int(box[0]) - 1), max(0, int(box[1]) - 1),
                      min(size - 1, int(box[2]) + 1), min(size - 1, int(box[3]) + 1))
    offs = [(i + 0.5) / SS for i in range(SS)]
    for py in range(y0, y1 + 1):
        row = cov[py]
        for px in range(x0, x1 + 1):
            hits = 0
            for oy in offs:
                for ox in offs:
                    if inside(px + ox, py + oy):
                        hits += 1
            row[px] = hits / (SS * SS)
    return cov


def point_in_polygon(x, y, poly):
    inside = False
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, yi = poly[i]; xj, yj = poly[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def make_icon(size, logo_frac, rounded):
    # Map the logo box to the icon, centred, logo_frac of the icon wide.
    bx0, by0, bx1, by1 = LOGO_BOX
    s = size * logo_frac / max(bx1 - bx0, by1 - by0)
    ox = size / 2 - (bx0 + bx1) / 2 * s
    oy = size / 2 - (by0 + by1) / 2 * s
    tx = lambda x, y: (ox + x * s, oy + y * s)

    mx, my = tx(MOON[0], MOON[1]); mr = MOON[2] * s
    cx, cy = tx(CUT[0], CUT[1]); cr = CUT[2] * s
    star = [tx(x, y) for x, y in STAR]

    def in_logo(x, y):
        if (x - mx) ** 2 + (y - my) ** 2 <= mr * mr and (x - cx) ** 2 + (y - cy) ** 2 > cr * cr:
            return True
        return point_in_polygon(x, y, star)

    fg = coverage(size, in_logo, (mx - mr, min(my - mr, star[0][1]), max(mx + mr, star[2][0]), my + mr))

    if rounded:
        r = size * 0.22
        def in_bg(x, y):
            qx = max(r - x, x - (size - r), 0)
            qy = max(r - y, y - (size - r), 0)
            return qx * qx + qy * qy <= r * r
        bg = coverage(size, in_bg, (0, 0, size, size))
    else:
        bg = [[1.0] * size for _ in range(size)]

    rows = []
    for y in range(size):
        t = y / (size - 1)
        bgc = [BG_TOP[k] + (BG_BOTTOM[k] - BG_TOP[k]) * t for k in range(3)]
        row = bytearray([0])  # PNG filter: none
        for x in range(size):
            f = fg[y][x]
            c = [bgc[k] * (1 - f) + FG[k] * f for k in range(3)]
            row += bytes([round(c[0]), round(c[1]), round(c[2]), round(255 * bg[y][x])])
        rows.append(bytes(row))
    return png(size, b"".join(rows))


def png(size, raw):
    def chunk(kind, data):
        c = kind + data
        return struct.pack(">I", len(data)) + c + struct.pack(">I", zlib.crc32(c) & 0xFFFFFFFF)
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)  # 8-bit RGBA
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr)
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


ICONS = [
    # file, size, logo size (fraction of icon), rounded corners
    ("icon-192.png", 192, 0.58, True),
    ("icon-512.png", 512, 0.58, True),
    ("icon-maskable-512.png", 512, 0.48, False),  # stays inside the 80% safe zone
    ("apple-touch-icon.png", 180, 0.56, False),    # iOS rounds the corners itself
]

if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    for name, size, frac, rounded in ICONS:
        with open(os.path.join(OUT, name), "wb") as f:
            f.write(make_icon(size, frac, rounded))
        print("wrote", name)
