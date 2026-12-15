const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const candidate = path.resolve("dist/cli.js");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ap-upgrade-"));
const app = path.join(root, "app");
const original = path.join(root, "node_modules/@roboco/actorport/dist/cli.js");
const call = (cli, ...args) =>
  execFileSync(process.execPath, [cli, ...args], {
    cwd: app,
    encoding: "utf8",
  });
const json = (...args) => JSON.parse(call(...args));
try {
  const url =
    "https://registry.npmjs.org/@roboco/actorport/-/actorport-0.1.0.tgz";
  const archive = path.join(root, "baseline.tgz");
  execFileSync("curl", [
    "--fail",
    "--silent",
    "--show-error",
    url,
    "-o",
    archive,
  ]);
  assert.equal(
    createHash("sha512").update(fs.readFileSync(archive)).digest("base64"),
    "r8CS14vLXFPrvQxqXxTr1m7L48ATuvMJyNsgXwb06MNKzRE5giRlqFS4lFuEsqJ4lrLqQ6DZRk02QKEBSmgfng==",
  );
  execFileSync("npm", [
    "install",
    "--prefix",
    root,
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    archive,
  ]);
  execFileSync(process.execPath, [original, "init", app]);
  const command = ["call", "legacy", "first", '{"add":3}'];
  const first = json(original, ...command);
  call(original, "keygen", "witness");
  fs.writeFileSync(
    path.join(app, "history.json"),
    call(original, "history", "legacy"),
  );
  fs.writeFileSync(
    path.join(app, "proof.json"),
    call(original, "sign", "history.json", "witness.private.pem"),
  );
  assert.equal(
    json(
      candidate,
      "verify",
      "history.json",
      "proof.json",
      "witness.public.pem",
    ).hash,
    first.hash,
  );
  assert.deepEqual(json(candidate, ...command), first);
  assert.equal(json(candidate, "call", "legacy", "next", '{"add":4}').state, 7);
  assert.equal(json(candidate, "replay", "legacy").state, 7);
  assert.equal(json(candidate, "attempts", "legacy").length, 3);
  assert.deepEqual(json(candidate, "history", "legacy")[0], first);
  console.log(
    "0.1.0 upgrade passed: signed evidence, duplicate receipt, append, replay and attempts",
  );
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
