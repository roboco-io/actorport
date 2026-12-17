"""Compile the diagram specification to portable release artifacts."""

import base64
import json
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from zipfile import ZipFile

from maps import REL, maps

out = Path(__file__).resolve().parents[1] / "docs/architecture/files"
out.mkdir(parents=True, exist_ok=True)
archive = ZipFile(sys.argv[1])
assets = {
    "s3": ("Amazon-Simple-Storage-Service", "s3", "#337127"),
    "lambda": ("AWS-Lambda", "lambda", "#d86610"),
    "dynamodb": ("Amazon-DynamoDB", "dynamodb", "#3653c4"),
    "cw": ("Amazon-CloudWatch", "cloudwatch", "#c32e7c"),
    "iam": ("AWS-Identity-and-Access-Management", "iam", "#ce2340"),
    "cdk": ("AWS-Cloud-Development-Kit", "cloud_development_kit", "#643bbb"),
    "cfn": ("AWS-CloudFormation", "cloudformation", "#bf267a"),
    "sns": ("Amazon-Simple-Notification-Service", "sns", "#c72d76"),
}
icons = {
    "terminal": "M3 5H29V26H3Z M8 11L13 16L8 21 M17 21H23",
    "code": "M10 8L3 16L10 24 M22 8L29 16L22 24 M19 4L13 28",
    "file": "M7 3H19L26 10V29H7Z M19 3V10H26 M12 16H21 M12 21H19",
    "shield": "M16 3L28 7V15Q28 24 16 29Q4 24 4 15V7Z M10 15L14 19L22 11",
    "db": "M4 8C4 1 28 1 28 8V24C28 31 4 31 4 24Z M4 8C4 15 28 15 28 8 M4 16C4 23 28 23 28 16",
}
ink = "#0a2246"
blue = "#155ae3"
green = "#087d77"
muted = "#436080"
line = "#4474ae"
W, H = 1200, 672
base = "https://github.com/roboco-io/actorport/blob/"
dev = "7c8b5615efb13c4b11a43fde6ba048a7c26b99fc"
labels = {
    "planned": [["verify", "scan"], ["sign", "retain"], ["dispatch", "retry"]],
    "system": [
        ["parse", "call", "insert"],
        ["invoke", "run", "write"],
        ["sign", "share"],
    ],
    "aws": [["synth", "deploy"], ["sign", "allow", "write"], ["grant", "log"]],
    "runtime": [
        ["route", "hash", "lookup"],
        ["copy", "link", "commit"],
        ["record", "reply"],
    ],
    "data": [["scope", "lookup"], [], ["link", "sign"]],
    "audit": [["check", "sign"], ["verify", "compare"], ["apply", "check"]],
    "observability": [["emit", "log", "graph"], ["alarm", "notify"], []],
    "security": [["invoke", "allow"], ["verify", "check"], ["scope", "store"]],
}


def elem(container, kind, **attrs):
    return ET.SubElement(
        container, kind, {k.replace("_", "-"): str(v) for k, v in attrs.items()}
    )


def rect(parent, x, y, w, h, fill, stroke="none", r=0, **attrs):
    return elem(
        parent,
        "rect",
        x=x,
        y=y,
        width=w,
        height=h,
        rx=r,
        fill=fill,
        stroke=stroke,
        **attrs,
    )


def text(parent, x, y, value, size, color=ink, bold=False, anchor="start"):
    elem(
        parent,
        "text",
        x=x,
        y=y,
        font_size=size,
        font_weight="bold" if bold else "normal",
        fill=color,
        text_anchor=anchor,
    ).text = value


def vertex(ident, value, x, y, w, h, style):
    cell = ET.SubElement(
        root, "mxCell", id=ident, value=value, style=style, parent="1", vertex="1"
    )
    ET.SubElement(
        cell,
        "mxGeometry",
        x=str(x),
        y=str(y),
        width=str(w),
        height=str(h),
        attrib={"as": "geometry"},
    )


def arrow(src, dst, x1, x2, y, label, mode=0):
    color = [line, green, "#c84c20"][mode]
    dashed = mode == 1
    end = 1 if x2 > x1 else -1
    elem(
        svg,
        "path",
        d=f"M{x1} {y} H{x2 - 8 * end}",
        stroke=color,
        stroke_width=2,
        stroke_dasharray="7 5" if dashed else "none",
    )
    elem(svg, "path", d=f"M{x2} {y}l{-10 * end} -5v10Z", fill=color)
    if not seq and slug == "aws":
        rect(svg, (x1 + x2) / 2 - 24, y - 24, 48, 18, "#f8faff")
    if seq:
        rect(
            svg,
            (x1 + x2) / 2 - len(label) * 4.4,
            y - 25,
            int(len(label) * 8.8),
            19,
            "white",
        )
    text(svg, (x1 + x2) / 2, y - 9, label, 16 if seq else 14, color, False, "middle")
    style = f"endArrow=block;strokeColor={color};strokeWidth=2;dashed={int(dashed)};fontSize=15;fontColor={color};labelBackgroundColor=#ffffff;"
    if seq:
        style += (
            f"exitX=0.5;exitY={(y - 178) / 440};entryX=0.5;entryY={(y - 178) / 440};"
        )
    cell = ET.SubElement(
        root,
        "mxCell",
        id=f"e{len(root)}",
        value=label,
        style=style,
        parent="1",
        edge="1",
        source=src,
        target=dst,
    )
    ET.SubElement(cell, "mxGeometry", relative="1", attrib={"as": "geometry"})


def draw_node(n, x, y, w, h):
    ident = "n" + str(len(nodes))
    nodes.append({**n, "x": x, "y": y, "w": w, "h": h})
    g = elem(svg, "g", id=ident)
    rect(g, x, y, w, h, "white", "#93afd0", 9, stroke_width=1.5)
    icon = n["icon"]
    ix = x + 14
    iy = y + h // 2 - 20
    if icon in assets:
        name, shape, color = assets[icon]
        file = next(f for f in archive.namelist() if f.endswith(f"/Arch_{name}_64.png"))
        encoded = base64.b64encode(archive.read(file)).decode()
        elem(
            g,
            "image",
            x=ix,
            y=iy,
            width=40,
            height=40,
            **{"xlink:href": "data:image/png;base64," + encoded},
        )
        vertex(
            ident + "icon",
            "",
            ix,
            iy,
            40,
            40,
            f"shape=mxgraph.aws4.resourceIcon;resIcon=mxgraph.aws4.{shape};aspect=fixed;fillColor={color};strokeColor=#FFFFFF;",
        )
    else:
        rect(g, ix, iy, 40, 40, "#e4efff", r=7)
        elem(
            g,
            "path",
            d=icons[icon],
            transform=f"translate({ix + 4} {iy + 4})",
            fill="none",
            stroke=blue,
            stroke_width=2.3,
            stroke_linejoin="round",
            stroke_linecap="round",
        )
    size = min(20, round((w - 72) / (len(n["name"]) * 0.59), 1))
    sub = min(16, round((w - 72) / (len(n["sub"]) * 0.53), 1))
    text(g, x + 66, y + h // 2 - 4, n["name"], size, ink, True)
    text(g, x + 66, y + h // 2 + 19, n["sub"], sub, muted)
    vertex(
        ident,
        n["name"] + "\n" + n["sub"],
        x,
        y,
        w,
        h,
        "rounded=1;arcSize=10;whiteSpace=wrap;fillColor=#ffffff;strokeColor=#93afd0;fontSize=16;fontColor=#0a2246;"
        + ("spacingLeft=49;" if icon in assets else ""),
    )
    if icon in assets:
        root[-1], root[-2] = root[-2], root[-1]
    return ident


for m in maps:
    slug = m["slug"]
    seq = bool(m["flows"])
    published = m["status"] == REL
    ref = "v0.1.0" if published else dev
    status = (
        "Released · v0.1.0"
        if published
        else (
            "Development · 7c8b561"
            if m["status"] == "Development"
            else "Planned · design only"
        )
    )
    for k, (scenario, exchanges) in enumerate((m["flows"] or {"": []}).items()):
        stem = slug + ("-" + str(k) if seq else "")
        title = m["title"] + (" / " + scenario if seq else "")
        svg = ET.Element(
            "svg",
            xmlns="http://www.w3.org/2000/svg",
            width=str(W),
            height=str(H),
            viewBox=f"0 0 {W} {H}",
            attrib={
                "xmlns:xlink": "http://www.w3.org/1999/xlink",
                "font-family": "Arial, sans-serif",
            },
        )
        elem(svg, "title").text = "ActorPort / " + title
        draw = ET.Element("mxfile", host="app.diagrams.net", type="device")
        model = elem(
            elem(draw, "diagram", name=title, id=stem),
            "mxGraphModel",
            page=1,
            pageWidth=W,
            pageHeight=H,
        )
        root = elem(model, "root")
        elem(root, "mxCell", id=0)
        elem(root, "mxCell", id=1, parent=0)
        rect(svg, 0, 0, W, H, "#ffffff")
        text(svg, 30, 46, "ActorPort", 26, blue, True)
        text(svg, 178, 46, title, 25, ink, True)
        text(
            svg, W - 32, 44, status, 17, green if published else "#91460d", True, "end"
        )
        vertex(
            "heading",
            "ActorPort  /  " + title + "     " + status,
            20,
            14,
            1160,
            44,
            "text;align=left;fontStyle=1;fontSize=22;fontColor=#0a2246",
        )
        nodes = []
        if slug == "aws":
            for j, (x, w, title2, color) in enumerate(
                [
                    (24, 274, "Workstation", "#eef5ff"),
                    (318, 858, "AWS account · one region", "#f8faff"),
                ]
            ):
                rect(svg, x, 74, w, 532, color, "#82a9cd", 9)
                text(svg, x + 18, 108, title2, 18, muted, True)
                vertex(
                    "group" + str(j),
                    title2,
                    x,
                    74,
                    w,
                    532,
                    "rounded=1;arcSize=5;verticalAlign=top;align=left;spacing=12;fillColor="
                    + color
                    + ";fontSize=18;strokeColor=#82a9cd;",
                )
            a, b, c = [row[1] for row in m["rows"]]
            placement = [
                (a[0], 0, 0),
                (a[1], 0, 1),
                (b[0], 0, 2),
                (a[2], 1, 1),
                (b[1], 1, 2),
                (b[2], 2, 2),
                (b[3], 3, 2),
                (c[0], 2, 1),
                (c[2], 3, 1),
            ]
            centers = {}
            for n, col, r in placement:
                x = [44, 334, 624, 914][col]
                y = 132 + 176 * r
                ident = draw_node(n, x, y, 234, 88)
                centers[ident] = (x + 117, y + 44)

            def connect(i, j, label, centers=centers, svg=svg, root=root):
                src, dst = "n" + str(i), "n" + str(j)
                x, y = centers[src]
                xx, yy = centers[dst]
                if y == yy:
                    arrow(src, dst, x + 117, xx - 117, y, label)
                    return
                delta = 1 if y < yy else -1
                elem(
                    svg,
                    "path",
                    d=f"M{x} {y + 44 * delta}V{yy - 54 * delta}",
                    stroke=line,
                    stroke_width=2,
                )
                elem(
                    svg,
                    "path",
                    d=f"M{x} {yy - 44 * delta}l-5 {-10 * delta}h10Z",
                    fill=line,
                )
                text(
                    svg,
                    x - 10 if i == 7 else x + 10,
                    (y + yy) // 2 + 3,
                    label,
                    15,
                    line,
                    False,
                    "end" if i == 7 else "start",
                )
                cell = elem(
                    root,
                    "mxCell",
                    id="e" + str(len(root)),
                    value=label,
                    style="endArrow=block;fontSize=14;labelBackgroundColor=#ffffff;",
                    parent=1,
                    edge=1,
                    source=src,
                    target=dst,
                )
                elem(cell, "mxGeometry", relative=1, **{"as": "geometry"})

            for args in [
                (0, 1, "bundle"),
                (1, 3, "deploy"),
                (3, 7, "create"),
                (7, 5, "grant access"),
                (2, 4, "sign"),
                (4, 5, "allow"),
                (5, 6, "write"),
            ]:
                connect(*args)
            # Route the log path above the data plane.
            elem(
                svg,
                "path",
                d="M800 484 V428 H1031 V406",
                stroke=line,
                stroke_width=2,
                fill="none",
            )
            elem(svg, "path", d="M1031 396l-5 10h10Z", fill=line)
            text(svg, 917, 419, "emit logs", 15, line, False, "middle")
            cell = elem(
                root,
                "mxCell",
                id="eLogs",
                value="emit logs",
                style="edgeStyle=orthogonalEdgeStyle;exitX=0.75;exitY=0;entryX=0.5;entryY=1;endArrow=block;labelBackgroundColor=#ffffff;",
                parent=1,
                edge=1,
                source="n5",
                target="n8",
            )
            elem(cell, "mxGeometry", relative=1, **{"as": "geometry"})
            for j, label in enumerate(
                [
                    "Stack resources",
                    "Lambda worker  ·  execution role  ·  on-demand table  ·  log group",
                    "CLI deploys a disposable stack. CDK retains data by default.",
                ]
            ):
                text(svg, 348, 155 + j * 29, label, 18, ink if not j else muted, not j)
                vertex(
                    "explain" + str(j),
                    label,
                    348,
                    134 + j * 29,
                    750,
                    28,
                    "text;align=left;fontSize=18;",
                )
        else:
            for i, row in enumerate(m["rows"]):
                caption, items, *opts = row
                connected = not opts or opts[0]
                top = 74 + i * 182
                if not seq:
                    rect(
                        svg,
                        24,
                        top,
                        1152,
                        166,
                        "#f3f8ff" if i != 1 else "#f2f9fa",
                        "#cfdfef",
                        12,
                    )
                    text(svg, 48, top + 33, caption, 18, muted, True)
                    vertex(
                        f"group{i}",
                        caption,
                        24,
                        top,
                        1152,
                        166,
                        "rounded=1;arcSize=8;verticalAlign=top;align=left;spacing=14;fillColor=#f3f8ff;strokeColor=#cfdfef;fontSize=17;fontStyle=1;fontColor=#436080",
                    )
                w = 234 if len(items) == 4 else 292
                gap = (1104 - w * len(items)) // (len(items) - 1)
                h = 88
                x0 = 48
                y = top + (10 if seq else 54)
                for j, n in enumerate(items):
                    x = x0 + j * (w + gap)
                    draw_node(n, x, y, w, h)
                    if seq:
                        center = x + w // 2
                        elem(
                            svg,
                            "path",
                            d=f"M{center} 175V617",
                            stroke="#81a1c3",
                            stroke_width=2,
                            stroke_dasharray="5 5",
                        )
                        vertex(
                            "life" + str(j),
                            "",
                            center - 1,
                            178,
                            2,
                            440,
                            "strokeColor=#81a1c3;fillColor=#81a1c3;",
                        )
                    elif j and connected:
                        arrow(
                            "n" + str(len(nodes) - 2),
                            "n" + str(len(nodes) - 1),
                            x - gap + 1,
                            x - 1,
                            y + h // 2,
                            labels[slug][i][j - 1],
                        )
        if seq:
            for num, (a, b, action, *mode) in enumerate(exchanges):
                y = 211 + num * 39
                text(svg, 39, y, str(num + 1), 15, muted)
                arrow(
                    "life" + str(a),
                    "life" + str(b),
                    165 + 290 * a,
                    165 + 290 * b,
                    y,
                    action,
                    *mode,
                )
        footer = (
            "Solid  /  Request       Dashed  /  Reply       Orange  /  Interrupted or conflicting operation"
            if seq
            else "Arrows show direction. Unconnected records belong to the same group."
        )
        if slug == "aws":
            footer = "Deployment and invocation are separate paths. The CLI calls the worker synchronously."
        text(svg, 32, 649, footer, 16, muted)
        text(svg, W - 32, 649, "actorport.roboco.io", 16, muted, True, "end")
        vertex(
            "foot",
            footer,
            32,
            627,
            1100,
            31,
            "text;align=left;fontSize=15;fontColor=#436080",
        )
        for ext, doc in [("svg", svg), ("drawio", draw)]:
            ET.indent(doc)
            ET.ElementTree(doc).write(
                out / f"{stem}.{ext}", encoding="utf-8", xml_declaration=True
            )
        for ext in ("pdf", "png"):
            subprocess.run(
                [
                    "rsvg-convert",
                    "-f",
                    ext,
                    "-z",
                    "2" if ext == "png" else "1",
                    "-o",
                    out / f"{stem}.{ext}",
                    out / f"{stem}.svg",
                ],
                check=True,
            )
    for n in nodes:
        n["url"] = (
            base + ref + ("/docs/" if slug == "planned" else "/src/") + n.pop("source")
        )
        n.pop("icon")
    m.update(nodes=nodes, revision=status, variants=list(m["flows"] or {}))
    del m["rows"], m["flows"]
(out.parent / "maps.json").write_text(
    json.dumps(maps, ensure_ascii=False, indent=2) + "\n"
)
