"""Check diagram downloads, component geometry and pinned source references."""

import json
import struct
import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path

root = Path(__file__).resolve().parents[1]
site = root / "docs/architecture"
views = json.loads((site / "maps.json").read_text())
assert len({m["slug"] for m in views}) == len(views) == 9
expected = set()
for view in views:
    for n in view["nodes"]:
        ref, target = n["url"].split("/blob/")[1].split("/", 1)
        path, _, lines = target.partition("#L")
        data = subprocess.check_output(["git", "show", f"{ref}:{path}"], cwd=root)
        assert not lines or all(
            1 <= int(num) <= len(data.splitlines()) for num in lines.split("-L")
        ), n
    for i in range(max(1, len(view["variants"]))):
        stem = view["slug"] + (f"-{i}" if view["variants"] else "")
        files = {
            ext: site / "files" / f"{stem}.{ext}"
            for ext in ("svg", "drawio", "pdf", "png")
        }
        expected.update(files.values())
        svg = ET.parse(files["svg"])
        for image in svg.findall(".//{*}image"):
            assert image.get("{http://www.w3.org/1999/xlink}href", "").startswith(
                "data:image/png;base64,"
            )
        cells = ET.parse(files["drawio"]).findall(".//mxCell")
        ids = {c.get("id") for c in cells}
        assert len(ids) == len(cells) and {"0", "1"} <= ids
        for cell in cells:
            if cell.get("edge"):
                assert cell.get("source") in ids and cell.get("target") in ids
        for j, n in enumerate(view["nodes"]):
            ident = f"n{j}"
            rect = svg.find(f".//{{*}}g[@id='{ident}']/{{*}}rect")
            assert ident in ids and rect is not None
            assert [int(rect.get(k)) for k in ("x", "y", "width", "height")] == [
                n[k] for k in ("x", "y", "w", "h")
            ]
        assert struct.unpack(">II", files["png"].read_bytes()[16:24]) == (2400, 1344)
        assert files["pdf"].read_bytes().startswith(b"%PDF-")
assert set((site / "files").glob("*")) == expected
print(
    f"{len(views)} views, {sum(len(m['nodes']) for m in views)} components, {len(expected)} downloads verified"
)
