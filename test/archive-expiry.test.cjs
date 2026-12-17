const { test } = require("node:test");
const assert = require("node:assert/strict");
const { cleanup } = require("../ops/archive/expire.cjs");
const name = "ActorPortArchive012345abcdef";
const cfg = {
  name,
  stack: "test:stack/" + name + "/1",
  cleaner: "test:stack/" + name + "Expiry/2",
  bucket: "mock",
  key: "checkpoint",
  owner: "owner",
  until: 1000,
  version: "first",
};
function fixture() {
  const stack = {
    StackId: cfg.stack,
    Tags: [{ Key: "ActorPortArchiveTrial", Value: name }],
    Outputs: [{ OutputKey: "Bucket", OutputValue: cfg.bucket }],
  };
  const versions = [{ Key: cfg.key, VersionId: cfg.version, IsLatest: true }];
  const mutations = [];
  const head = {
    VersionId: cfg.version,
    ObjectLockRetainUntilDate: new Date(1000),
  };
  const mock = {
    async send(cmd) {
      switch (cmd.constructor.name) {
        case "DescribeStacksCommand":
          return { Stacks: [stack] };
        case "ListObjectVersionsCommand":
          return { Versions: versions };
        case "HeadObjectCommand":
          return head;
        case "DeleteObjectCommand":
          assert.equal(cmd.input.VersionId, cfg.version);
          mutations.push("version");
          versions.pop();
          return {};
        case "DeleteStackCommand":
          assert.equal(cmd.input.StackName, cfg.stack);
          mutations.push("stack");
          return {};
        default:
          throw Error("unexpected operation");
      }
    },
  };
  return {
    stack,
    head,
    versions,
    mutations,
    run: (now) => cleanup(cfg, mock, mock, now),
  };
}
test("only the pinned checkpoint can be removed after retention", async () => {
  const f = fixture();
  assert.equal(await f.run(1000), "retained");
  assert.deepEqual(f.mutations, []);
  assert.equal(await f.run(1001), "deleting");
  assert.deepEqual(f.mutations, ["version", "stack"]);
});
test("cleanup stops on drift, new objects, extended holds or a different version", async () => {
  for (const change of [
    (f) => f.versions.push({}),
    (f) => (f.head.VersionId = "other"),
    (f) => (f.head.ObjectLockLegalHoldStatus = "ON"),
    (f) => (f.head.ObjectLockRetainUntilDate = new Date(1200)),
    (f) => (f.stack.Tags = []),
  ]) {
    const f = fixture();
    change(f);
    await assert.rejects(f.run(1001));
    assert.deepEqual(f.mutations, []);
  }
});
