"""Draws eval/results/boxes.json onto the photos: truth in green, prediction in red, one image per variant and photo.
Usage (from the project root): python eval/draw_boxes.py
Output: eval/results/boxes/<variant>__<photo>.png (git-ignored with eval/results/).
"""
import json
import os
from PIL import Image, ImageDraw

ROOT = os.getcwd()
rows = json.load(open(os.path.join(ROOT, 'eval', 'results', 'boxes.json'), encoding='utf8'))
out_dir = os.path.join(ROOT, 'eval', 'results', 'boxes')
os.makedirs(out_dir, exist_ok=True)

def px(box, w, h):
    y0, x0, y1, x1 = box
    return [x0 * w / 1000, y0 * h / 1000, x1 * w / 1000, y1 * h / 1000]

groups = {}
for r in rows:
    groups.setdefault((r['variant'], r['file']), []).append(r)

for (variant, file), rs in groups.items():
    im = Image.open(os.path.join(ROOT, 'eval', 'photos', file)).convert('RGB')
    w, h = im.size
    d = ImageDraw.Draw(im)
    for r in rs:
        for t in r['truth']:
            d.rectangle(px(t, w, h), outline=(40, 220, 90), width=4)
        if r['box']:
            b = px(r['box'], w, h)
            d.rectangle(b, outline=(255, 40, 40), width=4)
            d.text((b[0] + 4, max(0, b[1] - 14)), f"{r['target']} iou={r['iou']:.2f}", fill=(255, 40, 40))
    d.text((8, 8), variant, fill=(255, 255, 0))
    name = f"{variant}__{os.path.splitext(file)[0]}.png"
    im.save(os.path.join(out_dir, name))
    print(name)
