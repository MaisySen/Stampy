"""Make Stampies Counterpress app icon and splash art. No secrets. No network.
Run from the repo root: python scripts/make-assets.py
Writes assets/icon.png (1024x1024) and assets/splash.png (1242x2436).
"""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "assets"
OUT.mkdir(parents=True, exist_ok=True)

FOREST = (21, 71, 52)       # #154734 Stamp Forest
FOREST_DEEP = (14, 51, 37)  # #0E3325 Recessed forest bevel
LINEN = (245, 242, 235)     # #F5F2EB Warm stoneware card
VERMILION = (194, 65, 36)   # #C24124 Stamp ink accent
STONE_LINE = (198, 190, 176)  # #C6BEB0 Unstamped slot border
SLATE = (17, 17, 16)        # #111110 Roastery slate dark splash


def draw_punch_card(draw: ImageDraw.ImageDraw, cx: int, cy: int, scale: float) -> None:
    """Draw the Counterpress punch-card emblem centered at (cx, cy)."""
    card_w = int(608 * scale)
    card_h = int(452 * scale)
    x0 = cx - card_w // 2
    y0 = cy - card_h // 2
    x1 = x0 + card_w
    y1 = y0 + card_h

    # Subtle recessed dark-forest frame behind the card
    pad = int(68 * scale)
    draw.rounded_rectangle(
        [x0 - pad, y0 - pad, x1 + pad, y1 + pad],
        radius=int(132 * scale),
        fill=FOREST_DEEP,
    )

    # Warm stoneware loyalty card body
    draw.rounded_rectangle(
        [x0, y0, x1, y1],
        radius=int(64 * scale),
        fill=LINEN,
    )

    # Minimal header bar + vermilion counter dot
    bar_x0 = x0 + int(62 * scale)
    bar_y0 = y0 + int(56 * scale)
    bar_x1 = bar_x0 + int(224 * scale)
    bar_y1 = bar_y0 + int(28 * scale)
    draw.rounded_rectangle(
        [bar_x0, bar_y0, bar_x1, bar_y1],
        radius=max(4, int(14 * scale)),
        fill=FOREST,
    )
    dot_d = int(34 * scale)
    dot_x1 = x1 - int(62 * scale)
    dot_x0 = dot_x1 - dot_d
    dot_y0 = bar_y0 - int(3 * scale)
    draw.ellipse([dot_x0, dot_y0, dot_x1, dot_y0 + dot_d], fill=VERMILION)

    # 2x3 circular stamp punch grid
    stamp_d = int(96 * scale)
    gap_x = int(78 * scale)
    gap_y = int(42 * scale)
    grid_w = 3 * stamp_d + 2 * gap_x
    gx0 = cx - grid_w // 2
    gy0 = y0 + int(144 * scale)

    ring_inset = max(4, int(18 * scale))
    ring_w = max(2, int(6 * scale))
    open_w = max(3, int(9 * scale))

    for row in range(2):
        for col in range(3):
            sx0 = gx0 + col * (stamp_d + gap_x)
            sy0 = gy0 + row * (stamp_d + gap_y)
            sx1 = sx0 + stamp_d
            sy1 = sy0 + stamp_d
            idx = row * 3 + col
            if idx < 4:
                draw.ellipse([sx0, sy0, sx1, sy1], fill=FOREST)
                draw.ellipse(
                    [sx0 + ring_inset, sy0 + ring_inset, sx1 - ring_inset, sy1 - ring_inset],
                    outline=LINEN,
                    width=ring_w,
                )
            elif idx == 4:
                draw.ellipse([sx0, sy0, sx1, sy1], fill=VERMILION)
                draw.ellipse(
                    [sx0 + ring_inset, sy0 + ring_inset, sx1 - ring_inset, sy1 - ring_inset],
                    outline=LINEN,
                    width=ring_w,
                )
            else:
                draw.ellipse(
                    [sx0 + open_w // 2, sy0 + open_w // 2, sx1 - open_w // 2, sy1 - open_w // 2],
                    outline=STONE_LINE,
                    width=open_w,
                )


def main() -> None:
    # 1024x1024 App Icon
    icon = Image.new("RGB", (1024, 1024), FOREST)
    draw_icon = ImageDraw.Draw(icon)
    draw_punch_card(draw_icon, 512, 512, 1.0)
    icon.save(OUT / "icon.png")

    # 1242x2436 Splash Screen (Roastery Slate + centered Forest squircle)
    splash = Image.new("RGB", (1242, 2436), SLATE)
    draw_splash = ImageDraw.Draw(splash)
    sq_size = 420
    sq_x0 = (1242 - sq_size) // 2
    sq_y0 = (2436 - sq_size) // 2
    draw_splash.rounded_rectangle(
        [sq_x0, sq_y0, sq_x0 + sq_size, sq_y0 + sq_size],
        radius=96,
        fill=FOREST,
    )
    draw_punch_card(draw_splash, 621, 1218, 0.41)
    splash.save(OUT / "splash.png")
    print("Counterpress assets written to", OUT)


if __name__ == "__main__":
    main()
