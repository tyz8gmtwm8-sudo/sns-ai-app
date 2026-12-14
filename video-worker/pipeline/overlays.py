"""テロップと保存シートを透過PNGとして描く（1080x1920）。

参考リールに合わせて、白い明朝体（Noto Serif CJK JP）＋ぼかし影。
"""
import os

from PIL import Image, ImageDraw, ImageFilter, ImageFont

W, H = 1080, 1920
FONT_DIR = os.environ.get("FONT_DIR", "/usr/share/fonts/opentype/noto")


def font(weight: str, size: int) -> ImageFont.FreeTypeFont:
    # Noto CJK の ttc は index=0 が日本語（JP）
    return ImageFont.truetype(os.path.join(FONT_DIR, f"NotoSerifCJK-{weight}.ttc"), size, index=0)


def _fit(d, text, weight, size, max_w=980):
    while size > 28 and d.textlength(text, font=font(weight, size)) > max_w:
        size -= 2
    return size


def telop_png(telop: dict, out: str, style: str = "normal", center_y: int = 900) -> str:
    """telop = {"sub": 小さい一言(任意), "main": 本文（\\n で改行）}"""
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    sh = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d, ds = ImageDraw.Draw(img), ImageDraw.Draw(sh)
    lines = []
    if telop.get("sub"):
        lines.append((telop["sub"], "Medium", 52))
    main_size, main_w = (84, "SemiBold") if style == "title" else (62, "Medium")
    for t in str(telop.get("main", "")).split("\n"):
        if t:
            lines.append((t, main_w, main_size))
    lines = [(t, w, _fit(d, t, w, s)) for t, w, s in lines]
    gap = 18
    total = sum(int(s * 1.25) for _, _, s in lines) + gap * (len(lines) - 1)
    y = center_y - total // 2
    for t, w, s in lines:
        f = font(w, s)
        x = (W - d.textlength(t, font=f)) / 2
        ds.text((x + 2, y + 3), t, font=f, fill=(0, 0, 0, 200))
        d.text((x, y), t, font=f, fill=(255, 255, 255, 255))
        y += int(s * 1.25) + gap
    sh = sh.filter(ImageFilter.GaussianBlur(7))
    Image.alpha_composite(sh, img).save(out)
    return out


def save_sheet_png(info: dict, out: str) -> str:
    """店舗情報カード。info = {"title", "subtitle", "rows": [[ラベル, 値], ...], "note"}"""
    rows = info.get("rows", [])[:6]
    cw = 860
    ch = 360 + 100 * len(rows) + (80 if info.get("note") else 30)
    cx0, cy0 = (W - cw) // 2, max(200, 900 - ch // 2 - 40)
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    shadow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle([cx0, cy0 + 12, cx0 + cw, cy0 + ch + 12], 36,
                                             fill=(0, 0, 0, 110))
    img = Image.alpha_composite(img, shadow.filter(ImageFilter.GaussianBlur(20)))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([cx0, cy0, cx0 + cw, cy0 + ch], 36, fill=(250, 245, 236, 240))
    ink, accent = (58, 46, 38, 255), (176, 92, 52, 255)

    def ctext(t, y, f, fill):
        d.text(((W - d.textlength(t, font=f)) / 2, y), t, font=f, fill=fill)

    ctext(info.get("badge", "保存版"), cy0 + 52, font("Medium", 32), accent)
    title = info.get("title", "")
    ctext(title, cy0 + 110, font("SemiBold", _fit(d, title, "SemiBold", 92, cw - 120)), ink)
    if info.get("subtitle"):
        ctext(info["subtitle"], cy0 + 228, font("Medium", 38), ink)
    d.line([cx0 + 90, cy0 + 312, cx0 + cw - 90, cy0 + 312], fill=(176, 92, 52, 160), width=2)
    fl = font("SemiBold", 32)
    y = cy0 + 350
    for k, v in rows:
        d.rounded_rectangle([cx0 + 70, y, cx0 + 240, y + 52], 26, fill=(176, 92, 52, 235))
        fk = font("SemiBold", _fit(d, k, "SemiBold", 32, 150))
        d.text((cx0 + 155 - d.textlength(k, font=fk) / 2, y + 5), k, font=fk, fill=(255, 255, 255, 255))
        fv = font("Medium", _fit(d, str(v), "Medium", 36, cw - 300))
        d.text((cx0 + 268, y + 1), str(v), font=fv, fill=ink)
        y += 100
    if info.get("note"):
        ctext(info["note"], cy0 + ch - 60, font("Regular", 24), (120, 105, 95, 255))
    img.save(out)
    return out
