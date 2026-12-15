document.querySelectorAll("[data-example]").forEach((button) => {
  button.onclick = () =>
    document.getElementById(button.dataset.example).showModal();
});

document.querySelectorAll("[data-copy]").forEach(
  (button) =>
    (button.onclick = async () => {
      const notice =
        button.closest("dialog")?.querySelector("[role=status]") ??
        document.querySelector("#notice");
      const source = document.getElementById(button.dataset.copy);
      try {
        await navigator.clipboard.writeText(source.textContent);
        notice.textContent = "Copied to clipboard";
      } catch {
        const selection = getSelection();
        selection.selectAllChildren(source);
        notice.textContent = "Select Copy to finish";
      }
      clearTimeout(notice.delay);
      notice.delay = setTimeout(() => (notice.textContent = ""), 2400);
    }),
);
const verdict = document.querySelector("#verdict"),
  change = document.querySelector("#change"),
  events = document.querySelectorAll("[data-step]");
const bytes = (x) => Uint8Array.from(atob(x), (c) => c.charCodeAt(0));
const encode = (x) => new TextEncoder().encode(canonical(x));
function canonical(x) {
  if (Array.isArray(x)) return "[" + x.map(canonical).join(",") + "]";
  if (x && typeof x === "object")
    return (
      "{" +
      Object.keys(x)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + canonical(x[k]))
        .join(",") +
      "}"
    );
  return JSON.stringify(x);
}
async function verify({ history, proof, key }) {
  const { signature, ...head } = proof;
  const publicKey = await crypto.subtle.importKey(
    "spki",
    bytes(key.split("\n")[1]),
    "Ed25519",
    false,
    ["verify"],
  );
  if (
    !(await crypto.subtle.verify(
      "Ed25519",
      publicKey,
      bytes(signature),
      encode(head),
    ))
  )
    return false;
  let last = "";
  for (const [i, { hash, ...record }] of history.entries()) {
    if (
      record.version !== i + 1 ||
      record.actor !== head.actor ||
      record.previous !== last
    )
      return false;
    last = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", encode(record))),
      (v) => v.toString(16).padStart(2, "0"),
    ).join("");
    if (last !== hash) return false;
  }
  return head.version === history.length && last === head.hash;
}
function show(step, edited = false) {
  events.forEach((el, i) =>
    el.setAttribute("aria-pressed", String(step === i)),
  );
  document.querySelector("#step").textContent = [
    "State after request 1",
    "Retry returned version 1",
    edited ? "Edited version 2" : "State after request 3",
  ][step];
  document.querySelector("#value").textContent =
    step === 2 ? (edited ? "8" : "7") : "3";
}
let edited = false;
events.forEach((el, i) => (el.onclick = () => show(i, edited)));
async function run() {
  try {
    const sample = await (await fetch("./sample.json")).json();
    async function check() {
      change.disabled = true;
      const ok = await verify(sample);
      verdict.textContent = ok ? "✓ Full history verified" : "History mismatch";
      verdict.classList.toggle("error", !ok);
      change.disabled = false;
    }
    await check();
    change.onclick = async () => {
      edited = !edited;
      sample.history[1].state = edited ? 8 : 7;
      show(2, edited);
      change.textContent = edited ? "Restore original" : "Change 7 to 8";
      await check();
    };
  } catch {
    verdict.textContent = "Use the CLI to verify this export.";
    change.hidden = true;
  }
}
run();
