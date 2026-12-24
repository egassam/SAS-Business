"""Turns the app pictures from apps/web/e2e/site-pictures.spec.ts into the website's small files.
Usage: python3 apps/site/scripts/pictures.py <folder with the .png files>   (needs Pillow)"""
import glob, os, sys
from PIL import Image

out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public", "screens")
os.makedirs(out, exist_ok=True)
for f in sorted(glob.glob(os.path.join(sys.argv[1], "*.png"))):
    im = Image.open(f).convert("RGB")
    im = im.resize((618, round(im.height * 618 / im.width)), Image.LANCZOS).crop((0, 0, 618, 1140))
    im.save(os.path.join(out, os.path.basename(f)[:-4] + ".webp"), quality=80, method=6)
