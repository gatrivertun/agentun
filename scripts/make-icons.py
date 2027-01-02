"""由 agentun-logo.jpg 生成安卓图标，输出到 app/android-res/（打包时原样覆盖进工程）。

自适应图标的画布是 108dp，系统只保证中间直径 66dp 的圆不被裁掉，
所以图案缩进直径 62dp 的圆里，底色交给 background 层铺满。
用法：python scripts/make-icons.py
"""
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent / "app"
OUT = ROOT / "android-res"
SIZES = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}


def cutout():
    """把图案从绿底上抠下来，返回（透明底图案，底色）。"""
    px = np.asarray(Image.open(ROOT / "public/assets/agentun-logo.jpg").convert("RGB")).astype(float)
    bg = np.median(px[:60].reshape(-1, 3), axis=0)
    alpha = np.clip((np.linalg.norm(px - bg, axis=2) - 24) / 90, 0, 1)
    a = np.maximum(alpha, 0.02)[..., None]
    rgb = np.clip((px - bg * (1 - a)) / a, 0, 255)
    art = Image.fromarray(np.dstack([rgb, alpha * 255]).round().astype("uint8"))
    return art.crop(art.getchannel("A").point(lambda v: 255 * (v > 128)).getbbox()), tuple(int(round(v)) for v in bg)


def circle_of(art):
    """图案最小外接圆的圆心和半径。只看每行最左、最右的像素就够了。"""
    solid = np.asarray(art.getchannel("A")) > 128
    rows = np.nonzero(solid.any(1))[0]
    left = solid[rows].argmax(1)
    right = solid.shape[1] - 1 - solid[rows][:, ::-1].argmax(1)
    pts = np.concatenate([np.stack([left, rows], 1), np.stack([right, rows], 1)]).astype(float)
    c = pts.mean(0)
    for i in range(1, 4000):
        far = pts[((pts - c) ** 2).sum(1).argmax()]
        c += (far - c) / (i + 1)
    return c, np.sqrt(((pts - c) ** 2).sum(1).max())


def fit(art, circle, canvas, diameter):
    """按外接圆居中，放进直径为 diameter 的圆里。"""
    c, r = circle
    k = diameter / 2 / r
    out = Image.new("RGBA", (canvas, canvas))
    small = art.resize((round(art.width * k), round(art.height * k)), Image.LANCZOS)
    out.alpha_composite(small, (round(canvas / 2 - c[0] * k), round(canvas / 2 - c[1] * k)))
    return out


def plate(size, bg, radius):
    big = Image.new("L", (size * 4, size * 4))
    ImageDraw.Draw(big).rounded_rectangle((0, 0, size * 4 - 1, size * 4 - 1), radius * 4, fill=255)
    im = Image.new("RGBA", (size, size), (*bg, 255))
    im.putalpha(big.resize((size, size), Image.LANCZOS))
    return im


def main():
    art, bg = cutout()
    circle = circle_of(art)
    white = Image.new("RGBA", art.size, (255, 255, 255, 0))
    white.putalpha(art.getchannel("A"))
    for name, k in SIZES.items():
        d = OUT / f"mipmap-{name}"
        d.mkdir(parents=True, exist_ok=True)
        fit(art, circle, round(108 * k), 62 * k).save(d / "ic_launcher_foreground.png", optimize=True)
        fit(white, circle, round(108 * k), 62 * k).save(d / "ic_launcher_monochrome.png", optimize=True)
        s = round(48 * k)
        for file, radius in (("ic_launcher", s * 0.22), ("ic_launcher_round", s / 2)):
            im = plate(s, bg, radius)
            im.alpha_composite(fit(art, circle, s, s * 0.76))
            im.save(d / f"{file}.png", optimize=True)
        # 状态栏小图标只认透明度，彩色方图会变成一块白
        n = OUT / f"drawable-{name}"
        n.mkdir(exist_ok=True)
        fit(white, circle, round(24 * k), 23 * k).save(n / "ic_stat_agentun.png", optimize=True)
    (OUT / "values").mkdir(exist_ok=True)
    (OUT / "values/ic_launcher_background.xml").write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n'
        f'    <color name="ic_launcher_background">#{bg[0]:02X}{bg[1]:02X}{bg[2]:02X}</color>\n</resources>\n', "utf-8")
    v26 = OUT / "mipmap-anydpi-v26"
    v26.mkdir(exist_ok=True)
    for file in ("ic_launcher", "ic_launcher_round"):
        (v26 / f"{file}.xml").write_text(
            '<?xml version="1.0" encoding="utf-8"?>\n'
            '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
            '    <background android:drawable="@color/ic_launcher_background" />\n'
            '    <foreground android:drawable="@mipmap/ic_launcher_foreground" />\n'
            '    <monochrome android:drawable="@mipmap/ic_launcher_monochrome" />\n</adaptive-icon>\n', "utf-8")


if __name__ == "__main__":
    main()
