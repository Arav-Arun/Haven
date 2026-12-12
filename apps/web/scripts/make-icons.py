#!/usr/bin/env python3
"""Haven's icons: its mark (a shield holding a database over linked blocks) as monochrome line art.

The mark is kept once, as apps/web/public/haven-mark.webp: white on transparent, square, 512 px. Every icon is that
mark in the site's ink colour (#0d1b33), the way components/landing/Logo.tsx draws it: on the page colour for the
home-screen icons, on transparent for the favicon. Outputs are committed.

  python3 apps/web/scripts/make-icons.py                      # redraw the icons from haven-mark.webp
  python3 apps/web/scripts/make-icons.py --from <black-on-white.png>   # replace the mark first, then redraw
"""

import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
WEB = ROOT / "apps/web/public"
MARK = WEB / "haven-mark.webp"


def mark_from(src: Path) -> Image.Image:
    """A black-on-white drawing → a white mark on transparent, cropped and centred in a 512 px square."""
    grey = Image.open(src).convert("L")
    # Ink becomes opacity; the paper's near-white noise drops out, anti-aliased edges stay smooth.
    alpha = grey.point(lambda v: max(0, min(255, round((235 - v) * 255 / 215))))
    box = alpha.point(lambda v: 255 if v > 8 else 0).getbbox()
    alpha = alpha.crop(box)
    side = max(alpha.size)
    square = Image.new("L", (side, side), 0)
    square.paste(alpha, ((side - alpha.width) // 2, (side - alpha.height) // 2))
    square = square.resize((512, 512), Image.LANCZOS)
    out = Image.new("RGBA", (512, 512), (255, 255, 255, 0))
    out.putalpha(square)
    return out


INK = (0x0D, 0x1B, 0x33, 255)  # the site's text colour
PAPER = (0xEE, 0xF3, 0xFA, 255)  # the site's page colour


def icon(size: int, mark_share: float, background: bool) -> Image.Image:
    """The monochrome mark in ink, centred: on the page colour for home-screen icons (platforms need an opaque
    square and round it themselves), on transparent for the favicon. Drawn at 4x, then scaled down for smooth edges."""
    s = size * 4
    out = Image.new("RGBA", (s, s), PAPER if background else (0, 0, 0, 0))
    mark = Image.open(MARK).convert("RGBA")
    m = round(s * mark_share)
    out.paste(Image.new("RGBA", (m, m), INK), ((s - m) // 2, (s - m) // 2), mark.getchannel("A").resize((m, m), Image.LANCZOS))
    return out.resize((size, size), Image.LANCZOS)


def main() -> None:
    if "--from" in sys.argv:
        mark_from(Path(sys.argv[sys.argv.index("--from") + 1])).save(MARK, "WEBP", lossless=True, method=6)
    icon(512, 0.62, True).save(WEB / "icon-512.png", optimize=True)
    icon(192, 0.62, True).save(WEB / "icon-192.png", optimize=True)
    icon(512, 0.5, True).save(WEB / "icon-maskable-512.png", optimize=True)  # inside the maskable safe zone
    icon(180, 0.6, True).save(WEB / "apple-touch-icon.png", optimize=True)
    icon(64, 0.9, False).save(WEB / "favicon.png", optimize=True)

if __name__ == "__main__":
    main()
