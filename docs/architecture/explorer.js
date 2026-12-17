const $ = (id) => document.getElementById(id);
const viewer = $("viewer"),
  viewport = $("viewport"),
  drawing = $("drawing"),
  download = $("download");
let current,
  zoom = 1,
  maps = [];
function selectComponent(index) {
  const node = current.nodes[index];
  $("component").textContent = node.name;
  $("detail").textContent = node.detail;
  $("source").href = node.url;
  $("source").textContent = "View " + node.sourceFile + " ↗";
  $("components").selectedIndex = index;
  Array.from($("pins").children).forEach((el, i) =>
    el.setAttribute("aria-pressed", String(i === index)),
  );
}
$("components").onchange = (e) => {
  const index = e.target.selectedIndex;
  selectComponent(index);
  const node = current.nodes[index];
  viewport.scrollLeft =
    ((node.x + node.w / 2) * drawing.offsetWidth) / 1200 -
    viewport.clientWidth / 2;
  viewport.scrollTop =
    ((node.y + node.h / 2) * drawing.offsetHeight) / 672 -
    viewport.clientHeight / 2;
};
function scale(value) {
  const x =
    (viewport.scrollLeft + viewport.clientWidth / 2) / drawing.offsetWidth;
  const y =
    (viewport.scrollTop + viewport.clientHeight / 2) / drawing.offsetHeight;
  zoom = Math.max(1, Math.min(4, value));
  drawing.style.width = zoom * 100 + "%";
  viewport.style.maxHeight = zoom === 1 ? "none" : "74vh";
  viewport.scrollLeft =
    zoom === 1 ? 0 : x * drawing.offsetWidth - viewport.clientWidth / 2;
  viewport.scrollTop =
    zoom === 1 ? 0 : y * drawing.offsetHeight - viewport.clientHeight / 2;
  $("minus").disabled = zoom === 1;
  $("plus").disabled = zoom === 4;
  $("fit").textContent = zoom * 100 + "%";
}
$("plus").onclick = () => scale(zoom + 0.5);
$("minus").onclick = () => scale(zoom - 0.5);
$("fit").onclick = () => scale(1);
function expand(on) {
  viewer.classList.toggle("expanded", on);
  $("expand").setAttribute("aria-pressed", String(on));
  $("expand").setAttribute(
    "aria-label",
    on ? "Exit full screen" : "Full screen",
  );
  $("expand").title = $("expand").getAttribute("aria-label");
  if (!on) viewer.scrollTop = 0;
}
$("expand").onclick = async () => {
  if (document.fullscreenElement) {
    await document.exitFullscreen();
    return;
  }
  if (viewer.classList.contains("expanded")) return expand(false);
  try {
    await viewer.requestFullscreen();
  } catch {
    expand(true);
  }
};
document.addEventListener("fullscreenchange", () =>
  expand(document.fullscreenElement === viewer),
);
document.addEventListener("click", (e) => {
  if (!download.contains(e.target) || e.target.closest("a"))
    download.open = false;
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (download.open) download.open = false;
    else if (!document.fullscreenElement) expand(false);
  }
});
function render() {
  const [key, variant] = location.hash.slice(1).split("/");
  const map = maps.find((m) => m.slug === key) ?? maps[0];
  const id = map.variants.includes(variant) ? variant : map.variants[0];
  const filename =
    "./files/" + map.slug + (id ? "-" + map.variants.indexOf(id) : "");
  const heading = map.title + (id ? " / " + decodeURIComponent(id) : "");
  document.title = heading + " · ActorPort";
  $("failure").hidden = true;
  $("picture").onerror = () => {
    $("failure").hidden = false;
  };
  $("picture").src = filename + ".svg";
  $("picture").alt = heading + ". " + map.summary;
  download.querySelector("div").replaceChildren(
    ...["svg", "png", "pdf", "drawio"].map((ext) => {
      const a = document.createElement("a");
      a.href = filename + "." + ext;
      a.download = "actorport-" + a.href.split("/").pop();
      a.textContent = {
        svg: "SVG · Vector",
        png: "PNG · 2400 × 1344",
        pdf: "PDF · Print",
        drawio: "draw.io · Editable",
      }[ext];
      return a;
    }),
  );
  if (map === current) {
    Array.from($("scenarios").children).forEach((button, i) =>
      button.setAttribute("aria-pressed", String(map.variants[i] === id)),
    );
    scale(1);
    return;
  }
  current = map;
  $("heading").textContent = map.title;
  $("summary").textContent = map.summary;
  $("revision").textContent = map.revision;
  $("revision").className = "tag " + map.status.toLowerCase();
  $("focus").textContent = map.focus;
  $("scenarios").replaceChildren(
    ...map.variants.map((v) => {
      const button = document.createElement("button");
      button.textContent = decodeURIComponent(v);
      button.setAttribute("aria-pressed", String(v === id));
      button.onclick = () => {
        location.hash = map.slug + "/" + v;
      };
      return button;
    }),
  );
  document.querySelectorAll("#views a").forEach((a) => {
    if (a.hash === "#" + map.slug) {
      a.setAttribute("aria-current", "page");
      if (innerWidth <= 1020)
        $("views").parentElement.scrollLeft =
          a.offsetLeft - a.parentElement.offsetLeft - 6;
    } else a.removeAttribute("aria-current");
  });
  $("components").replaceChildren(
    ...map.nodes.map((n, i) => new Option(n.name + " · " + n.sub, i)),
  );
  $("pins").replaceChildren(
    ...map.nodes.map((n, i) => {
      const button = document.createElement("button");
      button.setAttribute("aria-label", n.name + " · " + n.sub);
      button.title = n.name + " — " + n.sub;
      Object.assign(button.style, {
        left: n.x / 12 + "%",
        top: n.y / 6.72 + "%",
        width: n.w / 12 + "%",
        height: n.h / 6.72 + "%",
      });
      button.onclick = () => {
        selectComponent(i);
        const panel = document.querySelector(".insight");
        if (panel.getBoundingClientRect().bottom > innerHeight)
          panel.scrollIntoView({ block: "nearest" });
      };
      return button;
    }),
  );
  scale(1);
  selectComponent(0);
}
async function start() {
  const res = await fetch("./maps.json");
  if (!res.ok) throw Error("No map data");
  maps = await res.json();
  let status = "";
  for (const map of maps) {
    if (status !== map.status) {
      const label = document.createElement("span");
      label.textContent = status = map.status;
      label.className = "tag " + status.toLowerCase();
      $("views").append(label);
    }
    map.nodes.forEach(
      (n) => (n.sourceFile = n.url.split("/").pop().split("#")[0]),
    );
    map.variants = map.variants.map(encodeURIComponent);
    const a = document.createElement("a");
    a.href = "#" + map.slug;
    a.textContent = map.title;
    $("views").append(a);
  }
  window.addEventListener("hashchange", render);
  render();
}
start().catch(() => {
  $("failure").hidden = false;
});
