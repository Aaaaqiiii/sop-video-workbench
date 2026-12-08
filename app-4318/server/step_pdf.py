"""Render A4 step sheets with the Pillow and Chinese font distributed with the host."""
import io
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, ImageOps
from PIL.PdfParser import PdfDict, PdfName, PdfParser

ROOT = Path(__file__).resolve().parents[2]
FONT = next(path for path in (ROOT / "runtime/fonts/NotoSansSC.ttf",
                              ROOT / "work/installer-tools/fonts/NotoSansSC.ttf") if path.is_file())
W, H, M = 1240, 1754, 90
WIDTH = W - 2 * M
INK, MUTED, TEAL = "#172d31", "#526468", "#17645c"


def face(size, weight=400):
    font = ImageFont.truetype(str(FONT), size)
    font.set_variation_by_axes([weight])
    return font


SMALL, BODY, NAME, TITLE = face(27), face(36), face(35, 600), face(52, 700)


def wrap(text, font, width):
    """Find the longest fitting prefix, including for unspaced Chinese text."""
    lines = []
    for paragraph in text.expandtabs(2).splitlines() or [""]:
        if not paragraph:
            if lines and lines[-1]:
                lines.append("")
            continue
        while paragraph:
            lo, hi = 1, min(len(paragraph), 256)
            while lo < hi:
                size = (lo + hi + 1) // 2
                if font.getlength(paragraph[:size]) <= width:
                    lo = size
                else:
                    hi = size - 1
            lines.append(paragraph[:lo])
            paragraph = paragraph[lo:]
    return lines


def timecode(frame):
    seconds, subframe = divmod(frame, 25)
    minutes, seconds = divmod(seconds, 60)
    hours, minutes = divmod(minutes, 60)
    return f"{hours:02}:{minutes:02}:{seconds:02}.{subframe * 40:03}"


def paginate(data):
    pages = []
    name = wrap(" ".join(data["name"].split()), NAME, WIDTH-155)
    for index, step in enumerate(data["steps"], 1):
        title = wrap(" ".join(step["title"].split()), TITLE, WIDTH)
        body = wrap(step["description"], BODY, WIDTH)
        with Image.open(step["image"]) as img:
            ratio = img.width / img.height
        picture_y = 220 + 52 * len(name) + 75 * len(title)
        body_limit = H - M - 75
        height = min(800, round(WIDTH / ratio), body_limit - picture_y - 140)
        first = True
        while first or body:
            body_y = picture_y + (height + 65 if first else 28)
            available = max(1, (body_limit - body_y) // 58)
            pages.append((index, step, name, title, first, picture_y, height, body_y, body[:available]))
            body = body[available:]
            first = False
    return pages


def render(data, part, number, count):
    index, step, name, title, first, picture_y, height, body_y, lines = part
    image = Image.new("RGB", (W, H), "white")
    draw = ImageDraw.Draw(image)
    def text(x, y, content, font, color=INK):
        draw.text((x, y), content, font=font, fill=color, anchor="lt")
    text(M, M, "图文操作步骤", SMALL, TEAL)
    draw.text((W-M, M), f'版本 V{data["version"]}', font=SMALL, fill=MUTED, anchor="rt")
    for i, line in enumerate(name):
        text(M, 146+i*52, line, NAME)
    y = 146+len(name)*52
    draw.line((M, y, W-M, y), fill="#c8d7d5", width=2)
    label = f"步骤 {index:02} / {len(data['steps']):02}"
    text(M, y+20, label + ("" if first else " · 续页"), SMALL, TEAL)
    draw.text((W-M, y+20), timecode(step["frame"]), font=SMALL, fill=MUTED, anchor="rt")
    for i, line in enumerate(title):
        text(M, y+73+i*75, line, TITLE)
    if first:
        with Image.open(step["image"]) as src:
            pic = ImageOps.contain(src, (WIDTH, height), Image.Resampling.LANCZOS)
            image.paste(pic, ((W-pic.width)//2, picture_y))
    if lines:
        # The gap after a screenshot stays consistent for horizontal and vertical films.
        for i, line in enumerate(lines):
            text(M, body_y + i*58, line, BODY)
    footer = H - M
    draw.line((M, footer-33, W-M, footer-33), fill="#c8d7d5", width=2)
    text(M, footer-10, f"成片第 {step['frame']+1} 帧  ·  25 帧/秒", SMALL, MUTED)
    draw.text((W-M, footer-10), f"{number} / {count}", font=SMALL, fill=MUTED, anchor="rt")
    return image


def write_pdf(data, output):
    pages = paginate(data)
    # Write one JPEG page at a time, keeping memory bounded for large step lists.
    with open(output, "w+b") as stream, PdfParser(f=stream, mode="w+b") as pdf:
        pdf.info["Title"] = f'{data["name"]} · V{data["version"]} 图文步骤'
        pdf.write_header()
        pdf.pages.extend(pdf.next_object_id(0) for _ in pages)
        pdf.write_catalog()
        for i, part in enumerate(pages):
            with render(data, part, i+1, len(pages)) as page, io.BytesIO() as jpeg:
                page.save(jpeg, format="JPEG", quality=90, subsampling=0)
                img = pdf.write_obj(None, stream=jpeg.getvalue(), Type=PdfName("XObject"),
                                    Subtype=PdfName("Image"), Width=W, Height=H, BitsPerComponent=8,
                                    ColorSpace=PdfName("DeviceRGB"), Filter=PdfName("DCTDecode"))
            # A4 in PDF points, 210 by 297 millimetres.
            contents = pdf.write_obj(None, stream=b"q 595.2756 0 0 841.8898 0 0 cm /Sheet Do Q\n")
            pdf.write_page(i, MediaBox=[0, 0, 595.2756, 841.8898],
                           Resources=PdfDict(XObject=PdfDict(Sheet=img)), Contents=contents)
        pdf.write_xref_and_trailer()


if __name__ == "__main__":
    with open(sys.argv[1], encoding="utf-8") as manifest:
        write_pdf(json.load(manifest), sys.argv[2])
