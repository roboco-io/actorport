const fs = require("node:fs");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const stack = fs.readFileSync(".actorport/drill-id", "utf8").trim();
assert.match(stack, /^ActorPortDrill[a-f0-9]{12}$/);
const target = stack + "-IsolatedRestore";
assert.ok(process.env.AWS_PROFILE);
assert.equal(process.env.AWS_REGION, "ap-northeast-2");
const backup = fs.readFileSync(".actorport/backup-arn", "utf8").trim();
const original = require("../.actorport/output.json")[stack].Table;
assert.ok(
  original.startsWith(stack + "-") &&
    backup.includes(":table/" + original + "/backup/"),
);
const aws = (...args) =>
  execFileSync("aws", ["dynamodb", ...args], { encoding: "utf8" });
async function run() {
  aws("wait", "table-exists", "--table-name", target);
  const { Table } = JSON.parse(
    aws("describe-table", "--table-name", target, "--output", "json"),
  );
  assert.equal(Table.TableName, target);
  assert.equal(Table.TableStatus, "ACTIVE");
  const pinned = ".actorport/restore-id";
  if (fs.existsSync(pinned))
    assert.equal(Table.TableId, fs.readFileSync(pinned, "utf8").trim());
  else throw Error("Missing table ID from restore response");
  const core = require("../dist");
  const { CloudStore } = require("../dist/aws");
  const source = new CloudStore(original);
  const restored = new CloudStore(target);
  const initial = await core.checkReceipts(source, "restore");
  assert.deepEqual(await core.checkReceipts(restored, "restore"), initial);
  assert.equal(await restored.hasRecords("canary"), false);
  const def = { version: "counter-1", initial: 0, reduce: (n, c) => n + c.add };
  const entry = await core.invoke(
    restored,
    def,
    "restore",
    "one",
    { add: 4 },
    "test",
  );
  assert.equal(entry.hash, initial.hash);
  assert.equal(entry.version, 1);
  const rows = await core.history(restored, "restore");
  assert.equal(core.replay(def, rows), 4);
  assert.equal((await core.attempts(restored, "restore")).length, 3);
  assert.equal((await core.attempts(source, "restore")).length, 2);
  const report = {
    lostVersions: 0,
    version: entry.version,
    state: entry.state,
    retry: "duplicate",
    verifiedAt: new Date().toISOString(),
  };
  fs.writeFileSync(".actorport/restored.json", JSON.stringify(report));
  console.log(report);
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
