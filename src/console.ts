import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { inspectLocal } from "./inspector";
import { validateId } from "./index";

function directory(file: string, base: string) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA trusted_schema=OFF");
    const rows = db
      .prepare("SELECT DISTINCT actor FROM records ORDER BY actor LIMIT 101")
      .all();
    const links = rows
      .slice(0, 100)
      .map(({ actor }) => {
        const name = validateId(String(actor));
        return (
          '<li><a href="' +
          base +
          "?actor=" +
          encodeURIComponent(name) +
          '">' +
          name +
          "</a></li>"
        );
      })
      .join("");
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>ActorPort · Local actors</title>
 <meta name="viewport" content="width=device-width, initial-scale=1">
 <style>body{font:17px/1.65 system-ui;background:#eff6ff;color:#112e58;max-width:760px;margin:5vw auto;padding:0 20px}
 ul{list-style:none;padding:0}li{border-bottom:1px solid #d4e2f4;background:white}a{color:#164fb5;display:block;padding:12px;overflow-wrap:anywhere}input,button{font:inherit;max-width:100%;padding:4px 9px}button{background:#164fb5;color:white;border:0;border-radius:5px}</style></head>
 <body><h1>ActorPort Inspector</h1><p>Read-only SQLite view. Reload to see new commands. Keep this address private.</p>
 <form action="${base}"><label>Actor ID <input name="actor" required maxlength="200"></label> <button>Inspect</button></form>
 <h2>Local actors</h2><ul>${links}</ul>${rows.length > 100 ? "Showing the first 100 actors. Enter an ID to find another actor." : ""}</body></html>`;
  } finally {
    db.close();
  }
}
export async function serveInspector(file: string) {
  const base = "/" + randomBytes(24).toString("hex") + "/";
  directory(file, base);
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    const origin = "http://127.0.0.1:" + req.socket.localPort;
    const deny = () => {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Unavailable");
    };
    if (
      req.method !== "GET" ||
      req.headers.host !== origin.slice(7) ||
      (req.headers.origin && req.headers.origin !== origin) ||
      req.headers["sec-fetch-site"] === "cross-site"
    )
      return deny();
    try {
      const url = new URL(req.url || "/", origin);
      if (url.origin !== origin || url.pathname !== base) return deny();
      const actor = url.searchParams.get("actor");
      if (!actor)
        res.setHeader(
          "Content-Security-Policy",
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
        );
      const page = actor
        ? await inspectLocal(file, actor)
        : directory(file, base);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(page);
    } catch {
      deny();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw Error("Inspector unavailable");
  }
  return { url: "http://127.0.0.1:" + address.port + base, server };
}
