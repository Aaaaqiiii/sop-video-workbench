"""Check the screenshots inside the exported PDF against separately decoded test frames."""
import io
import sys

import numpy as np
from PIL import Image
from PIL.PdfParser import PdfParser

with PdfParser(filename=sys.argv[1], mode="rb") as pdf:
    assert len(pdf.pages) > 3
    for index, path in zip((0, 1, -1), sys.argv[2:]):
        page = pdf.read_indirect(pdf.pages[index])
        assert abs(page[b"MediaBox"][2] - 595.276) < .01
        assert abs(page[b"MediaBox"][3] - 841.89) < .01
        refs = page[b"Resources"][b"XObject"]
        sheet = Image.open(io.BytesIO(pdf.read_indirect(next(iter(refs.values()))).buf)).convert("RGB")
        # The test movie's saturated color bars distinguish the video from text and paper.
        colors = np.asarray(sheet).astype("int16")
        y, x = np.where(colors.max(axis=2) - colors.min(axis=2) > 150)
        photo = sheet.crop((x.min(), y.min(), x.max()+1, y.max()+1))
        reference = Image.open(path).convert("RGB")
        assert abs(photo.width/photo.height - reference.width/reference.height) < .012
        def sample(im):
            return np.asarray(im.resize((96, 96), Image.Resampling.LANCZOS)).astype("float32")
        assert np.abs(sample(photo) - sample(reference)).mean() < 3.0, f"Wrong screenshot on page {index}"
