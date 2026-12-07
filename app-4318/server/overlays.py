"""Rasterize the same card and draggable note for the editor and the encoder."""
import json
import os
import sys
from PIL import Image, ImageColor, ImageDraw, ImageFont, ImageOps

with open(sys.argv[1], encoding="utf-8") as stream:
    data = json.load(stream)
W, H = data["width"], data["height"]
fonts = os.path.join(os.environ.get("WINDIR", "C:/Windows"), "Fonts")


def font(size, bold=False):
    size = max(9, round(size))
    native = os.path.join(fonts, "msyhbd.ttc" if bold else "msyh.ttc")
    if os.path.isfile(native):
        return ImageFont.truetype(native, size)
    bundled = os.path.join(os.path.dirname(__file__), "..", "..", "runtime", "fonts", "NotoSansSC.ttf")
    face = ImageFont.truetype(bundled, size)
    face.set_variation_by_axes([700 if bold else 400])
    return face


def wrap(text, face, width):
    lines = []
    for paragraph in text.split("\n"):
        line = ""
        for char in paragraph:
            if line and face.getlength(line + char) > width:
                lines.append(line)
                line = ""
            line += char
        lines.append(line)
    return lines


if data["kind"] == "note":
    style = data.get("textStyle") or {}
    color = ImageColor.getrgb(style.get("color", "#ffffff"))
    size = max(9, round(min(W, H) * .046 * style.get("sizePercent", 100) / 100))
    text = data["text"]
    while True:
        face = font(size, True)
        px, py = round(size * .56), round(size * .32)
        lines = wrap(text, face, W * .91 - 2 * px)
        spacing = round(size * 1.38)
        if len(lines) * spacing + 2 * py <= H * .94 or size <= 9:
            break
        if "\n" in text:
            text = " ".join(text.splitlines())
        else:
            size = max(9, size - 1)
    image = Image.new("RGBA", (round(max(map(face.getlength, lines))) + 2 * px + 2, len(lines) * spacing + 2 * py))
    draw = ImageDraw.Draw(image)
    rgb = [v / 255 for v in color]
    linear = [v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4 for v in rgb]
    luminance = sum(a * b for a, b in zip(linear, (.2126, .7152, .0722)))
    background = (20, 33, 33, 226) if luminance > .20 else (250, 250, 246, 238)
    draw.rounded_rectangle((0, 0, image.width - 1, image.height - 1), radius=round(size * .3), fill=background)
    for i, line in enumerate(lines):
        draw.text((image.width / 2, py + (i + .5) * spacing), line, font=face, anchor="mm", fill=color)
elif data["kind"] == "step":
    image = Image.new("RGBA", (W, H), (0, 0, 0, 116))
    draw = ImageDraw.Draw(image)
    lines = []
    for key, fraction in (("small", .045), ("large", .092)):
        if data[key]:
            face = font(min(W, H) * fraction, True)
            rows = wrap(data[key], face, W * .88)
            lines.extend((row, face, round(face.size * 1.4)) for row in rows)
    y = (H - sum(h for _, _, h in lines)) / 2
    for line, face, height in lines:
        draw.text((W / 2, y + height / 2), line, font=face, anchor="mm", fill="white")
        y += height
else:
    image = Image.new("RGB", (W, H), "#F4F3ED")
    draw = ImageDraw.Draw(image)
    unit = min(W, H)
    pad = round(unit * .052)
    title = font(unit * .060, True)
    step = font(unit * .035)
    draw.text((pad, pad), "材料和工具", font=title, anchor="lt", fill="#183F36")
    subtitle = data["stepName"]
    while step.getlength(subtitle) > W - 2 * pad:
        step = font(step.size - 1)
        if step.size <= 9:
            break
    draw.text((pad, pad + title.size * 1.38), subtitle, font=step, anchor="lt", fill="#455D55")
    top = round(pad + title.size * 1.5 + step.size * 1.6)
    rows = data["items"]
    columns = 2 if W > H and len(rows) > 1 else 1
    count = (len(rows) + columns - 1) // columns
    gap = round(unit * .018)
    cell_w = (W - 2 * pad - gap * (columns - 1)) // columns
    cell_h = (H - pad - top - gap * (count - 1)) // count
    for i, item in enumerate(rows):
        x = pad + (i % columns) * (cell_w + gap)
        y = top + (i // columns) * (cell_h + gap)
        draw.rounded_rectangle((x, y, x + cell_w, y + cell_h), radius=gap, fill="white", outline="#D3DBD5", width=2)
        inset = max(6, min(gap, cell_h // 12))
        stacked = cell_h > cell_w * .55
        photo_w = cell_w - 2 * inset if stacked else round(cell_w * .34)
        photo_h = round(cell_h * .58) if stacked else cell_h - 2 * inset
        if item.get("path"):
            uploaded = Image.open(item["path"])
            photo = ImageOps.exif_transpose(uploaded).convert("RGB")
            photo = ImageOps.contain(photo, (photo_w, photo_h), Image.Resampling.LANCZOS)
            draw.rectangle((x+inset,y+inset,x+inset+photo_w,y+inset+photo_h),fill="#EEF0EA")
            image.paste(photo, (x + inset + (photo_w-photo.width)//2, y + inset + (photo_h-photo.height)//2))
        else:
            photo_h, photo_w = 0, 0
        tx = x + inset if stacked else x + photo_w + inset * 2
        ty = y + inset * 2 + photo_h if stacked else y + inset
        room_w, room_h = x + cell_w - inset - tx, y + cell_h - inset - ty
        factor = min(unit * .044, room_h * .27)
        while True:
            name, spec = font(factor,True), font(factor*.80)
            heading = ("工具   " if item["category"]=="tool" else "材料   ") + item["name"]
            first, second = wrap(heading,name,room_w), wrap(item["spec"],spec,room_w) if item["spec"] else []
            if (len(first)*name.size+len(second)*spec.size)*1.4 <= room_h or factor <= 10:
                break
            factor -= 1
        for lines, face, color in [(first,name,"#183F36"), (second,spec,"#455D55")]:
            for line in lines:
                draw.text((tx,ty),line,font=face,fill=color,anchor="lt")
                ty += face.size * 1.4
image.save(sys.argv[2])
