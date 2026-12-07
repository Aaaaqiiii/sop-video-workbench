"""Render one boxed, already oriented source frame using the bundled CPU model."""

import json
import sys
from pathlib import Path

import ncnn
import numpy as np
from PIL import Image


def bounds(box, width, height):
    # Match the even pixel boundaries of the video's 4:2:0 crop.
    def axis(start, fraction, length):
        size = min(length, max(2, round(fraction * length) // 2 * 2))
        first = max(0, min(length - size, round(start * length) // 2 * 2))
        return first, first + size

    left, right = axis(box["x"], box["w"], width)
    top, bottom = axis(box["y"], box["h"], height)
    return left, top, right, bottom


def upscale(frame, rect):
    left, top, right, bottom = rect
    result = Image.new("RGB", ((right - left) * 4, (bottom - top) * 4))
    # Overlap gives edge pixels real neighbouring source content and bounds model memory.
    tile, margin = 192, 24
    with ncnn.Net() as net:
        net.opt.use_vulkan_compute = False
        net.opt.num_threads = 6
        if net.load_param("realesrnet-x4plus.param") or net.load_model("realesrnet-x4plus.bin"):
            raise RuntimeError("cannot load RealESRNet weights")
        for y in range(top, bottom, tile):
            for x in range(left, right, tile):
                end_x, end_y = min(x + tile, right), min(y + tile, bottom)
                x0, y0 = max(0, x - margin), max(0, y - margin)
                patch = frame.crop((x0, y0, min(frame.width, end_x + margin), min(frame.height, end_y + margin)))
                pixels = np.asarray(patch)
                planes = np.ascontiguousarray(pixels.transpose(2, 0, 1), dtype=np.float32) / 255
                with net.create_extractor() as extractor:
                    if extractor.input("data", ncnn.Mat(planes).clone()):
                        raise RuntimeError("invalid model input")
                    code, output = extractor.extract("output")
                    if code:
                        raise RuntimeError("model inference failed")
                    values = np.array(output, copy=True).transpose(1, 2, 0)
                if values.shape != (patch.height * 4, patch.width * 4, 3) or not np.isfinite(values).all():
                    raise RuntimeError("invalid model output")
                rgb = np.uint8(np.clip(values * 255 + 0.5, 0, 255))
                if not rgb.any() and pixels.mean() > 15:
                    raise RuntimeError("unexpected black model output")
                core = Image.fromarray(rgb).crop(((x-x0)*4, (y-y0)*4, (end_x-x0)*4, (end_y-y0)*4))
                result.paste(core, ((x-left)*4, (y-top)*4))
    return result


def main():
    source, target, selection, pixel_aspect = sys.argv[1:]
    with Image.open(source) as image:
        frame = image.convert("RGB")
    rect = bounds(json.loads(selection), frame.width, frame.height)
    w, h = rect[2] - rect[0], rect[3] - rect[1]
    # A native crop already larger than the 1080p detail pane only needs downscaling.
    if w * float(pixel_aspect) >= 912 or h >= 888:
        detail = frame.crop(rect)
    else:
        detail = upscale(frame, rect)
    detail.save(Path(target), format="PNG")


if __name__ == "__main__":
    main()
