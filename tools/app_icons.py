# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 AUTEVICO Bureau contributors
#
# Writes the program icon for every system to src-tauri/icons (run: python3 tools/app_icons.py;
# needs rsvg-convert from librsvg). The drawing is the AUTEVICO Bureau Words icon: a white "W"
# and six lines of text on a green gradient (#009933 to #00CC66), drawn on a 10000 x 10000 grid.
#
#   Windows   icon.ico: the full square
# Up to 256 px the six lines are put on whole pixels (at least one pixel high, with at least one
# pixel between them), so that they stay six separate lines even at 16 px.
#   macOS     icon.icns: the shape of macOS 11 and later (824 of 1024 px, rounded, with a shadow)
#   Linux     32x32.png, 128x128.png, 128x128@2x.png, icon.png: the square with a small margin
#   Android   adaptive icon (gradient background, foreground and monochrome layer in the safe
#             zone), legacy and round icons
#   iOS       square images without transparency (the system rounds the corners)
#   Store     Square*Logo.png, StoreLogo.png (Windows packages)

import io
import os
import struct
import subprocess
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'src-tauri', 'icons')

GREEN_A = '#009933'
GREEN_B = '#00CC66'

W_POINTS = ('5496.2,7503.8 6296.2,7503.8 6771.2,6553.8 7246.2,5603.8 7721.2,6553.8 8196.2,7503.8 '
            '8996.2,7503.8 8996.2,2503.8 8196.2,2503.8 8196.2,5903.8 8121.2,5753.8 7246.2,4003.8 '
            '6371.2,5753.8 6296.2,5903.8 6296.2,2503.8 5496.2,2503.8')
LINES = [2503.8, 3423.8, 4343.8, 5263.8, 6183.8, 7103.8]   # height 400 each
LINE_LEFT, LINE_RIGHT, LINE_HEIGHT = 996.2, 4496.2, 400
SNAP_BELOW = 257   # pixel sizes that get lines on whole pixels


def gradient(gid, x1=1460, y1=1468, x2=8531, y2=8539):
    return (f'<linearGradient id="{gid}" gradientUnits="userSpaceOnUse" x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}">'
            f'<stop offset="0" stop-color="{GREEN_A}"/><stop offset="1" stop-color="{GREEN_B}"/></linearGradient>')


def snapped_lines(px, off, k):
    """The six lines (y, height, x, width in grid units of the drawing) on whole pixels of an image
    of px pixels, where the drawing is placed at off grid units and scaled by k."""
    unit = px / 10000                      # pixels per grid unit of the image
    to_px = lambda u: (off + u * k) * unit
    to_grid = lambda p: (p / unit - off) / k
    scale = k * unit
    # whole pixels from one line to the next; a line takes at least half of it (at 32 px: 2 px
    # line, 1 px gap), so that the lines stay bright when they are this small
    pitch = max(2, round((LINES[1] - LINES[0]) * scale))
    height = max(1, round(pitch * 0.5 + 0.01))
    gap = pitch - height
    total = 6 * height + 5 * gap
    centre = to_px((LINES[0] + LINES[-1] + LINE_HEIGHT) / 2)
    top = int(centre - total / 2 + 0.5)
    left, right = round(to_px(LINE_LEFT)), round(to_px(LINE_RIGHT))
    return [(to_grid(top + i * (height + gap)), height / scale, to_grid(left), (right - left) / scale) for i in range(6)]


def artwork(fill='#FFFFFF', px=None, off=0.0, k=1.0):
    """The W and the six lines; px: the size of a small image (lines on whole pixels), off and k:
    where the drawing is placed in that image (grid units, scale)."""
    out = f'<polygon fill="{fill}" points="{W_POINTS}"/>'
    if px and px < SNAP_BELOW:
        for y, h, x, w in snapped_lines(px, off, k):
            out += f'<rect fill="{fill}" x="{x:.2f}" y="{y:.2f}" width="{w:.2f}" height="{h:.2f}"/>'
    else:
        for y in LINES:
            out += f'<rect fill="{fill}" x="{LINE_LEFT}" y="{y}" width="{LINE_RIGHT - LINE_LEFT:g}" height="{LINE_HEIGHT}"/>'
    return out


def svg(body, size=10000, view='0 0 10000 10000', defs=''):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="{view}">'
            f'<defs>{defs}</defs>{body}</svg>')


# the icon as the user drew it: rounded square (radius 2500), full size
def full(px=None, radius=2500):
    return svg(f'<rect width="10000" height="10000" rx="{radius}" fill="url(#g)"/>' + artwork(px=px),
               defs=gradient('g'))


# a margin around the full icon (Linux, legacy Android); m = margin in grid units
def padded(m, px=None):
    s = (10000 - 2 * m) / 10000
    return svg(f'<g transform="translate({m} {m}) scale({s})"><rect width="10000" height="10000" rx="2500" fill="url(#g)"/>'
               + artwork(px=px, off=m, k=s) + '</g>', defs=gradient('g'))


# macOS 11+: the shape is 824 of 1024 (80.47 %), corner radius 185.4 of 1024, a soft shadow below
def macos(px=None):
    k = 10000 / 1024
    size = 824 * k
    off = 100 * k
    r = 185.4 * k
    s = size / 10000
    shadow = ('<filter id="s" x="-20%" y="-20%" width="140%" height="140%">'
              f'<feGaussianBlur in="SourceAlpha" stdDeviation="{10 * k:.1f}"/>'
              f'<feOffset dy="{10 * k:.1f}"/><feComponentTransfer><feFuncA type="linear" slope="0.3"/></feComponentTransfer>'
              '<feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>')
    return svg(f'<g filter="url(#s)"><rect x="{off:.1f}" y="{off:.1f}" width="{size:.1f}" height="{size:.1f}" rx="{r:.1f}" fill="url(#g)"/></g>'
               f'<g transform="translate({off:.1f} {off:.1f}) scale({s:.5f})">' + artwork(px=px, off=off, k=s) + '</g>',
               defs=gradient('g', off + 1460 * s, off + 1468 * s, off + 8531 * s, off + 8539 * s) + shadow)


# iOS: the whole square, no transparency (the system cuts the corners)
def ios(px=None):
    return svg('<rect width="10000" height="10000" fill="url(#g)"/>' + artwork(px=px), defs=gradient('g', 0, 0, 10000, 10000))


# Android adaptive icon (108 x 108 dp; only the circle of 66 dp in the middle is always visible).
# The drawing (8000 x 5000 grid units) is scaled so that its corners stay inside that circle.
ADAPTIVE_SCALE = 0.56   # width of the drawing in parts of the canvas: 0.56 * 108 dp = 60.5 dp


def adaptive_artwork(fill):
    # centre of the drawing: (4996.2, 5003.8)
    s = ADAPTIVE_SCALE * 10000 / 8000
    tx = 5000 - 4996.2 * s
    ty = 5000 - 5003.8 * s
    return f'<g transform="translate({tx:.1f} {ty:.1f}) scale({s:.5f})">' + artwork(fill=fill) + '</g>'


def android_foreground():
    return svg(adaptive_artwork('#FFFFFF'))


def android_monochrome():
    return svg(adaptive_artwork('#FFFFFF'))


def android_background():
    return svg('<rect width="10000" height="10000" fill="url(#g)"/>', defs=gradient('g', 0, 0, 10000, 10000))


def android_round():
    s = 0.92
    m = 10000 * (1 - s) / 2
    return svg(f'<circle cx="5000" cy="5000" r="{5000 * s:.0f}" fill="url(#g)"/>' + adaptive_artwork('#FFFFFF'),
               defs=gradient('g', m, m, 10000 - m, 10000 - m))


def render(svg_text, size, opaque=False):
    with tempfile.NamedTemporaryFile('w', suffix='.svg', delete=False, encoding='utf-8') as f:
        f.write(svg_text)
        name = f.name
    try:
        args = ['rsvg-convert', '-w', str(size), '-h', str(size)]
        if opaque:
            args += ['-b', GREEN_A]
        data = subprocess.run(args + [name], check=True, capture_output=True).stdout
    finally:
        os.unlink(name)
    if opaque:
        data = strip_alpha(data)
    return data


# PNG without an alpha channel (iOS refuses app icons with transparency).
def strip_alpha(png):
    try:
        from PIL import Image
    except ImportError:
        return png
    img = Image.open(io.BytesIO(png)).convert('RGB')
    out = io.BytesIO()
    img.save(out, 'PNG', optimize=True)
    return out.getvalue()


def write(path, data):
    full_path = os.path.join(OUT, path)
    os.makedirs(os.path.dirname(full_path), exist_ok=True)
    with open(full_path, 'wb') as f:
        f.write(data)


def ico(images):
    # images: list of (size, png bytes); PNG entries (Windows Vista and later)
    header = struct.pack('<HHH', 0, 1, len(images))
    entries = b''
    offset = 6 + 16 * len(images)
    blobs = b''
    for size, png in images:
        dim = 0 if size >= 256 else size
        entries += struct.pack('<BBBBHHII', dim, dim, 0, 0, 1, 32, len(png), offset)
        offset += len(png)
        blobs += png
    return header + entries + blobs


def icns(entries):
    # entries: list of (type, png bytes)
    body = b''.join(t.encode('ascii') + struct.pack('>I', len(p) + 8) + p for t, p in entries)
    return b'icns' + struct.pack('>I', len(body) + 8) + body


def main():
    # Windows: every size that Windows uses at 100-200 % scaling (title bar, taskbar, Alt+Tab,
    # Explorer), so that it never scales an image (scaling blurs the thin lines)
    write('icon.ico', ico([(s, render(full(px=s), s)) for s in (16, 20, 24, 28, 30, 32, 36, 40, 42, 48, 56, 60, 64, 72, 80, 96, 128, 256)]))
    for name, size in [('Square30x30Logo.png', 30), ('Square44x44Logo.png', 44), ('Square71x71Logo.png', 71),
                       ('Square89x89Logo.png', 89), ('Square107x107Logo.png', 107), ('Square142x142Logo.png', 142),
                       ('Square150x150Logo.png', 150), ('Square284x284Logo.png', 284), ('Square310x310Logo.png', 310),
                       ('StoreLogo.png', 50)]:
        write(name, render(full(px=size), size))

    # Linux (and the window icon): a small margin as in the icon themes
    write('32x32.png', render(padded(300, px=32), 32))
    write('64x64.png', render(padded(400, px=64), 64))
    write('128x128.png', render(padded(500), 128))
    write('128x128@2x.png', render(padded(500), 256))
    write('icon.png', render(padded(500), 512))

    # macOS
    mac = macos()
    write('icon.icns', icns([
        ('icp4', render(macos(px=16), 16)), ('icp5', render(macos(px=32), 32)), ('ic11', render(macos(px=32), 32)),
        ('icp6', render(macos(px=64), 64)), ('ic12', render(macos(px=64), 64)), ('ic07', render(mac, 128)),
        ('ic08', render(mac, 256)), ('ic13', render(mac, 256)), ('ic09', render(mac, 512)),
        ('ic14', render(mac, 512)), ('ic10', render(mac, 1024)),
    ]))

    # iOS (the names of `tauri icon`, used by `tauri ios init`)
    for name, size in [('AppIcon-20x20@1x.png', 20), ('AppIcon-20x20@2x.png', 40), ('AppIcon-20x20@2x-1.png', 40),
                       ('AppIcon-20x20@3x.png', 60), ('AppIcon-29x29@1x.png', 29), ('AppIcon-29x29@2x.png', 58),
                       ('AppIcon-29x29@2x-1.png', 58), ('AppIcon-29x29@3x.png', 87), ('AppIcon-40x40@1x.png', 40),
                       ('AppIcon-40x40@2x.png', 80), ('AppIcon-40x40@2x-1.png', 80), ('AppIcon-40x40@3x.png', 120),
                       ('AppIcon-60x60@2x.png', 120), ('AppIcon-60x60@3x.png', 180), ('AppIcon-76x76@1x.png', 76),
                       ('AppIcon-76x76@2x.png', 152), ('AppIcon-83.5x83.5@2x.png', 167), ('AppIcon-512@2x.png', 1024)]:
        write(os.path.join('ios', name), render(ios(px=size), size, opaque=True))

    # Android
    for density, scale in [('mdpi', 1), ('hdpi', 1.5), ('xhdpi', 2), ('xxhdpi', 3), ('xxxhdpi', 4)]:
        d = f'mipmap-{density}'
        size = round(48 * scale)
        write(os.path.join('android', d, 'ic_launcher.png'), render(padded(400, px=size), size))
        write(os.path.join('android', d, 'ic_launcher_round.png'), render(android_round(), round(48 * scale)))
        layer = round(108 * scale)
        write(os.path.join('android', d, 'ic_launcher_foreground.png'), render(android_foreground(), layer))
        write(os.path.join('android', d, 'ic_launcher_background.png'), render(android_background(), layer))
        write(os.path.join('android', d, 'ic_launcher_monochrome.png'), render(android_monochrome(), layer))
    adaptive = ('<?xml version="1.0" encoding="utf-8"?>\n'
                '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
                '  <background android:drawable="@mipmap/ic_launcher_background"/>\n'
                '  <foreground android:drawable="@mipmap/ic_launcher_foreground"/>\n'
                '  <monochrome android:drawable="@mipmap/ic_launcher_monochrome"/>\n'
                '</adaptive-icon>\n')
    write(os.path.join('android', 'mipmap-anydpi-v26', 'ic_launcher.xml'), adaptive.encode())
    write(os.path.join('android', 'mipmap-anydpi-v26', 'ic_launcher_round.xml'), adaptive.encode())
    write(os.path.join('android', 'values', 'ic_launcher_background.xml'),
          ('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n'
           f'  <color name="ic_launcher_background">{GREEN_A}</color>\n</resources>\n').encode())

    # the drawing itself (for the documentation and other programs of AUTEVICO Bureau)
    with open(os.path.join(ROOT, 'tools', 'icons', 'app-icon.svg'), 'w', encoding='utf-8', newline='\n') as f:
        f.write(full().replace('width="10000" height="10000" viewBox', 'width="512" height="512" viewBox') + '\n')
    print('ok')


if __name__ == '__main__':
    main()
