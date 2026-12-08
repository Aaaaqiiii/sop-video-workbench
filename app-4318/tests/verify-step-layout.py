import importlib.util
import sys
from pathlib import Path

from PIL import Image, ImageChops

script = Path(__file__).resolve().parents[1] / "server" / "step_pdf.py"
spec = importlib.util.spec_from_file_location("sheet", script)
sheet = importlib.util.module_from_spec(spec)
sys.dont_write_bytecode = True
spec.loader.exec_module(sheet)
photo = Path(sys.argv[1]) / "portrait.png"
Image.new("RGB", (55, 100), "blue").save(photo)
step = {"image": str(photo), "frame": 4, "title": "标" * 100, "description": "这里是操作说明"}
data = {"name": "名" * 100, "version": 1, "steps": [step]}
def footer(desc):
    step["description"] = desc
    part = sheet.paginate(data)[0]
    image = sheet.render(data, part, 1, 1)
    return image.crop((0, image.height - 140, image.width, image.height))
assert ImageChops.difference(footer("这里是操作说明"), footer("")).getbbox() is None, "操作说明超出页脚"
