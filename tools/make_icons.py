#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2026 The Echo Player authors
"""Generic radio app icons for the web app manifest. Drawn, not traced from any brand.

Writes site/icons/{icon-192,icon-512,icon-maskable-512,apple-touch-icon}.png from the
light style tokens. Maskable art stays inside the 80% safe zone (radius 0.4 of the size,
https://www.w3.org/TR/appmanifest/#icon-masks). PNGs carry no text chunks; run
`exiftool -all= -overwrite_original site/icons/*.png` afterwards to be certain."""
import pathlib
from PIL import Image, ImageDraw
from presentation import palettes
P = pathlib.Path(__file__).resolve().parents[1]
SITE = P/'site'
S = 4  # supersampling factor

def radio(size, maskable):
    c = palettes((SITE/'style.css').read_text())['light']
    big = size*S
    im = Image.new('RGB', (big, big), c['bg'] if maskable else c['brown'])
    d = ImageDraw.Draw(im)
    if not maskable:
        # Any-purpose icon: full brown tile, cream radio. Launchers that do not mask show the square.
        body, panel, speaker, ring, dial = c['cream'], c['brown'], c['orange'], c['cream'], c['mustard']
    else:
        body, panel, speaker, ring, dial = c['brown'], c['cream'], c['orange'], c['brown'], c['mustard']
    k = 0.72 if maskable else 1.0  # shrink art toward the centre for the safe zone
    def box(x0, y0, x1, y1):
        f = lambda v: (0.5 + (v-0.5)*k)*big
        return (f(x0), f(y0), f(x1), f(y1))
    w = max(1, int(0.03*big*k))
    d.line((*box(0.30, 0.30, 0.30, 0.30)[:2], *box(0.62, 0.12, 0.62, 0.12)[:2]), fill=body, width=w)  # antenna
    d.rounded_rectangle(box(0.14, 0.30, 0.86, 0.80), radius=0.07*big*k, fill=body)  # cabinet
    d.ellipse(box(0.22, 0.40, 0.52, 0.70), fill=speaker)  # speaker
    for r in (0.11, 0.07):
        d.ellipse(box(0.37-r, 0.55-r, 0.37+r, 0.55+r), outline=ring, width=max(1, int(0.018*big*k)))
    d.rounded_rectangle(box(0.58, 0.40, 0.80, 0.52), radius=0.02*big*k, fill=panel)  # tuning window
    d.line((*box(0.66, 0.41, 0.66, 0.41)[:2], *box(0.66, 0.51, 0.66, 0.51)[:2]), fill=speaker, width=max(1, int(0.012*big*k)))
    d.ellipse(box(0.60, 0.58, 0.68, 0.66), fill=dial)  # knobs
    d.ellipse(box(0.71, 0.58, 0.79, 0.66), fill=dial)
    return im.resize((size, size), Image.Resampling.LANCZOS)

def main():
    out = SITE/'icons'; out.mkdir(exist_ok=True)
    for name, size, maskable in [('icon-192', 192, False), ('icon-512', 512, False),
                                 ('icon-maskable-512', 512, True), ('apple-touch-icon', 180, False)]:
        radio(size, maskable).save(out/f'{name}.png', optimize=True)

if __name__ == '__main__':
    main()
