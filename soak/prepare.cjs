const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const { randomBytes, createHash } = require("node:crypto");
const assert = require("node:assert/strict");
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
assert.equal(
  git("status", "--porcelain"),
  "",
  "Use a clean dedicated worktree",
);
const commit = git("rev-parse", "HEAD");
const proof = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
assert.equal(proof.tree, git("rev-parse", "HEAD^{tree}"));
assert.equal(proof.result, "passed");
assert.equal(proof.full, true);
assert(proof.checks?.some((c) => c.name === "cli" && c.result === "passed"));
const archive = fs.readFileSync(process.argv[3]);
const hash = createHash("sha256").update(archive).digest("hex");
assert.equal(hash, proof.archive_sha256, "Use the exact verified npm archive");
fs.mkdirSync(".actorport", { recursive: true });
for (const file of [
  "start",
  "stack-id",
  "outputs.json",
  "results.json",
  "candidate.json",
])
  assert(!fs.existsSync(".actorport/" + file), "Use a fresh trial directory");
const name = "ActorPortRC" + randomBytes(6).toString("hex");
const start = (Math.ceil(Date.now() / 60000) + 4) * 60000;
fs.writeFileSync(
  ".actorport/candidate.json",
  JSON.stringify({ name, commit, hash, start }),
  { flag: "wx" },
);
fs.writeFileSync(".actorport/start", String(start), { flag: "wx" });
console.log(name, new Date(start).toISOString());
