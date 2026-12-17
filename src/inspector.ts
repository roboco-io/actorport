import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  attempts,
  history,
  validateId,
  verifyHistory,
  type Store,
} from "./index";

// Runs entirely in the exported document. Keep all dependencies local.
function render() {
  const byId = (id: string) => document.getElementById(id)!;
  const encoded = (byId("snapshot") as HTMLTemplateElement).content
    .textContent!;
  const { actor, entries, log } = JSON.parse(
    new TextDecoder().decode(
      Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)),
    ),
  );
  const from = byId("from") as HTMLSelectElement,
    to = byId("to") as HTMLSelectElement;
  const reveal = byId("reveal") as HTMLInputElement;
  reveal.checked = false;
  const row = (id: string, cells: string[]) => {
    const tr = (byId(id) as HTMLTableSectionElement).insertRow();
    for (const text of cells) tr.insertCell().textContent = text;
  };
  const latest = entries.length;
  byId("summary").textContent =
    latest +
    " versions · " +
    log.length +
    " attempts · " +
    log.filter((a: any) => a.outcome === "unresolved").length +
    " unresolved";
  for (const picker of [from, to]) {
    if (!latest) picker.disabled = true;
    for (let i = 1; i <= latest; i++)
      picker.add(new Option("v" + i, String(i)));
  }
  from.value = String(Math.max(1, latest - 1));
  to.value = String(latest);
  function compare() {
    if (!latest) return;
    const before = entries[Number(from.value) - 1].state;
    const after = entries[Number(to.value) - 1].state;
    const show = (x: unknown) =>
      x === undefined ? "—" : reveal.checked ? JSON.stringify(x) : "•••";
    byId("diff").replaceChildren();
    let changes = 0;
    function visit(path: string, a: any, b: any) {
      if (a === b) return;
      if (
        a &&
        b &&
        typeof a === "object" &&
        typeof b === "object" &&
        Array.isArray(a) === Array.isArray(b)
      ) {
        for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
          const key = k.replaceAll("~", "~0").replaceAll("/", "~1");
          visit(
            path + "/" + key,
            Object.hasOwn(a, k) ? a[k] : undefined,
            Object.hasOwn(b, k) ? b[k] : undefined,
          );
        }
        return;
      }
      changes++;
      if (changes <= 200)
        row("diff", [
          a === undefined ? "Added" : b === undefined ? "Removed" : "Changed",
          reveal.checked ? path || "(root)" : "Field " + changes,
          show(a),
          show(b),
        ]);
    }
    visit("", before, after);
    byId("changes").textContent =
      changes === 0
        ? "No changes."
        : changes +
          " field changes" +
          (changes > 200 ? " (first 200 shown)" : "");
    byId("current").textContent = reveal.checked
      ? JSON.stringify(after, null, 2)
      : "Values hidden";
  }
  function refresh() {
    byId("actor").textContent = reveal.checked ? actor : "Masked actor";
    const mask = (x: string) => (reveal.checked ? x : "•••");
    byId("versions").replaceChildren();
    byId("attempts").replaceChildren();
    for (const v of entries.slice().reverse())
      row("versions", [
        "v" + v.version,
        v.time,
        mask(v.id),
        mask(v.attempt),
        mask(v.hash),
      ]);
    for (const a of log.slice().reverse())
      row("attempts", [
        a.outcome,
        a.time,
        mask(a.id),
        mask(a.attempt),
        mask(a.caller),
      ]);
    compare();
  }
  reveal.onchange = refresh;
  from.onchange = to.onchange = compare;
  refresh();
}

export async function inspectLocal(
  path: string,
  actor: string,
  trusted?: { proof: Parameters<typeof verifyHistory>[1]; key: string },
): Promise<string> {
  validateId(actor);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA trusted_schema=OFF; BEGIN");
    const query = db.prepare(
      "SELECT k,data FROM records WHERE actor=? AND substr(k,1,1)=? ORDER BY k",
    );
    const unsupported = async (): Promise<never> => {
      throw Error("Read-only inspection");
    };
    const source: Store = {
      insert: unsupported,
      get: unsupported,
      async list(a, prefix, last, checkRow) {
        if (last) throw Error("Expected a complete history");
        return query.all(a, prefix).map(({ k, data }) => {
          const parsed = JSON.parse(String(data));
          checkRow?.(String(k), parsed);
          return parsed;
        });
      },
    };
    const original = await history(source, actor);
    if (trusted) verifyHistory(original, trusted.proof, trusted.key);
    const entries = original.map(
      ({ id, attempt, version, state, time, hash }) => ({
        id,
        attempt,
        version,
        state,
        time,
        hash,
      }),
    );
    const log = (await attempts(source, actor)).map(
      ({ id, attempt, caller, time, outcome }) => ({
        id,
        attempt,
        caller,
        time,
        outcome,
      }),
    );
    db.exec("COMMIT");
    if (!entries.length && !log.length)
      throw Error("No records for this actor");
    const data = Buffer.from(JSON.stringify({ actor, entries, log })).toString(
      "base64",
    );
    const script = "(" + render.toString() + ")()";
    const hash = createHash("sha256").update(script).digest("base64");
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ActorPort Inspector</title>
<style>
*{box-sizing:border-box}body{margin:auto;padding:4vw;max-width:1160px;background:#eff6ff;color:#102b51;font:16px/1.5 system-ui,sans-serif}
header,section{padding:clamp(16px,3vw,30px);margin-bottom:18px;border-radius:12px;background:white}
header{background:#112e58;color:white;border-top:6px solid #4796ff}
h1,h2{margin:0 0 10px;line-height:1.2;letter-spacing:-.03em;overflow-wrap:anywhere}h2{font-size:20px}
p{margin:10px 0}small{color:#b9d6ff}strong,summary{color:#164fb5}
label{display:inline-block;font-weight:600;margin-right:12px}input,select{accent-color:#165de8;font:inherit;padding:5px}
table{border-collapse:collapse;width:100%;text-align:left;font-size:14px}
td,th{padding:10px;border-bottom:1px solid #dae6f5;vertical-align:top}
td{font:13px/1.6 monospace;overflow-wrap:anywhere;min-width:11ch}th{color:#154cb1;background:#f2f7ff}
details{margin-top:16px}summary{cursor:pointer}div,pre{overflow:auto;max-height:26rem}pre{white-space:pre-wrap;overflow-wrap:anywhere}
</style></head>
<body><header><small>ActorPort Inspector / Local snapshot</small><h1 id="actor"></h1><p id="summary"></p></header>
<noscript>This report needs JavaScript to display local records.</noscript>
<section><strong>Sensitive export</strong>
<p>This file contains unencrypted states and identifiers. Masking only hides them on screen. Keep it private.</p>
<label><input type="checkbox" autocomplete="off" id="reveal"> Reveal values and identifiers</label>
<p>${entries.length ? "The stored history passed structural and hash-chain checks." : "No committed history."} ${trusted ? "The history matches the supplied signed checkpoint. Confirm that the key and checkpoint are current and trusted." : "No independent checkpoint was verified."} Attempts are unsigned.</p></section>
<section><h2>Compare versions</h2>
<label>From <select id="from"></select></label><label>To <select id="to"></select></label>
<p role="status" id="changes">${entries.length ? "" : "No versions available."}</p>
<div><table aria-label="State changes"><thead><tr><th>Change</th><th>JSON pointer</th><th>Before</th><th>After</th></tr></thead><tbody id="diff"></tbody></table></div>
<details><summary>Destination state</summary><pre id="current"></pre></details></section>
<section><h2>Version history</h2><div><table aria-label="Committed versions"><thead><tr><th>Version</th><th>Started (UTC)</th><th>Command</th><th>Attempt</th><th>SHA-256</th></tr></thead><tbody id="versions"></tbody></table></div></section>
<section><h2>Attempt timeline</h2><p>Newest first. An unresolved intake has no recorded outcome at snapshot time.</p>
<div><table aria-label="Attempts"><thead><tr><th>Outcome</th><th>Started (UTC)</th><th>Command</th><th>Attempt</th><th>Caller</th></tr></thead><tbody id="attempts"></tbody></table></div></section>
<template id="snapshot">${data}</template><script>${script}</script></body></html>`;
  } finally {
    db.close();
  }
}
