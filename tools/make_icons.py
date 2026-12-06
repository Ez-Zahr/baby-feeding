"""Draws the app icons (a rocking cradle on lavender) into ../icons.

Pure Python, no dependencies: shapes are rasterised with 4x4 supersampling
and written as PNG with zlib. Run from anywhere:  python tools/make_icons.py
The cradle matches the inline SVG logo in index.html (100x100 box):
  bassinet  M22 44h56a28 24 0 0 1-56 0z      (lower half of an ellipse)
  hood      M50 44V24.92A20 20 0 0 1 76 44z  (part of a circle, peach)
  legs      M38 66l-4 12M62 66l4 12          (strokes, width 6)
  rocker    M24 80q26 10 52 0                (stroke, width 6)
"""
import os
import struct
import zlib

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "icons")
SS = 4  # supersampling per axis

BG_TOP = (167, 150, 221)     # lavender, lighter at the top
BG_BOTTOM = (133, 113, 204)
CREAM = (255, 248, 242)
PEACH = (245, 185, 154)

STROKE = 6
LOGO_BOX = (21, 24, 79, 88)  # x0, y0, x1, y1 of the drawing, strokes included


def quad_points(p0, p1, p2, steps=24):
    pts = []
    for i in range(steps + 1):
        t = i / steps
        u = 1 - t
        pts.append((u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
                    u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]))
    return pts


ROCKER = quad_points((24, 80), (50, 90), (76, 80))
LEGS = [((38, 66), (34, 78)), ((62, 66), (66, 78))]


def seg_dist2(x, y, a, b):
    dx, dy = b[0] - a[0], b[1] - a[1]
    ll = dx * dx + dy * dy or 1e-9
    t = max(0.0, min(1.0, ((x - a[0]) * dx + (y - a[1]) * dy) / ll))
    ex, ey = a[0] + t * dx - x, a[1] + t * dy - y
    return ex * ex + ey * ey


# Shape tests in logo coordinates (100x100 box)
def in_bed(x, y):
    return y >= 44 and ((x - 50) / 28) ** 2 + ((y - 44) / 24) ** 2 <= 1


def in_hood(x, y):
    return x >= 50 and y <= 44 and (x - 56) ** 2 + (y - 44) ** 2 <= 400


def in_strokes(x, y):
    r2 = (STROKE / 2) ** 2
    for a, b in LEGS:
        if seg_dist2(x, y, a, b) <= r2:
            return True
    for a, b in zip(ROCKER, ROCKER[1:]):
        if seg_dist2(x, y, a, b) <= r2:
            return True
    return False


def make_icon(size, logo_frac, rounded):
    bx0, by0, bx1, by1 = LOGO_BOX
    s = size * logo_frac / max(bx1 - bx0, by1 - by0)
    ox = size / 2 - (bx0 + bx1) / 2 * s
    oy = size / 2 - (by0 + by1) / 2 * s
    radius = size * 0.22
    offs = [(i + 0.5) / SS for i in range(SS)]
    n = SS * SS

    def in_bg(px, py):
        if not rounded:
            return True
        qx = max(radius - px, px - (size - radius), 0)
        qy = max(radius - py, py - (size - radius), 0)
        return qx * qx + qy * qy <= radius * radius

    lx0, ly0 = int(ox + bx0 * s) - 1, int(oy + by0 * s) - 1
    lx1, ly1 = int(ox + bx1 * s) + 1, int(oy + by1 * s) + 1

    rows = []
    for py in range(size):
        t = py / (size - 1)
        bgc = [BG_TOP[k] + (BG_BOTTOM[k] - BG_TOP[k]) * t for k in range(3)]
        row = bytearray([0])  # PNG filter: none
        for px in range(size):
            cream = peach = alpha = 0
            in_logo_box = lx0 <= px <= lx1 and ly0 <= py <= ly1
            edge = rounded and (px < radius or px > size - radius) and (py < radius or py > size - radius)
            if in_logo_box or edge:
                for oy_ in offs:
                    for ox_ in offs:
                        X, Y = px + ox_, py + oy_
                        if in_bg(X, Y):
                            alpha += 1
                        if in_logo_box:
                            x, y = (X - ox) / s, (Y - oy) / s
                            if in_hood(x, y):
                                peach += 1
                            elif in_bed(x, y) or in_strokes(x, y):
                                cream += 1
                a, c, p = alpha / n, cream / n, peach / n
            else:
                a, c, p = 1.0, 0.0, 0.0
            col = [bgc[k] * (1 - c - p) + CREAM[k] * c + PEACH[k] * p for k in range(3)]
            row += bytes([round(col[0]), round(col[1]), round(col[2]), round(255 * a)])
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
    ("icon-192.png", 192, 0.60, True),
    ("icon-512.png", 512, 0.60, True),
    ("icon-maskable-512.png", 512, 0.50, False),  # stays inside the 80% safe zone
    ("apple-touch-icon.png", 180, 0.58, False),    # iOS rounds the corners itself
]

if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    for name, size, frac, rounded in ICONS:
        with open(os.path.join(OUT, name), "wb") as f:
            f.write(make_icon(size, frac, rounded))
        print("wrote", name)
