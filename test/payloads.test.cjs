const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const { createHash } = require("node:crypto");
const { PutObjectCommand, GetObjectCommand } = require("@aws-sdk/client-s3");
const { invoke, replay, history } = require("../dist");
const { LocalStore } = require("../dist/local");
const { S3Payloads } = require("../dist/payloads");
const actor = "tenant:red/frame";
function fixture(maxBytes = 1024 * 1024) {
  const objects = new Map();
  const requests = [];
  const client = {
    async send(request) {
      const input = request.input;
      requests.push(input);
      const { Key, Bucket, VersionId } = input;
      assert.equal(Bucket, "frames");
      if (request instanceof PutObjectCommand) {
        assert.equal(input.IfNoneMatch, "*");
        assert.equal(
          input.ChecksumSHA256,
          createHash("sha256").update(input.Body).digest("base64"),
        );
        if (objects.has(Key))
          throw Object.assign(Error("exists"), { name: "PreconditionFailed" });
        objects.set(Key, Buffer.from(input.Body));
        return { VersionId: "version-1" };
      }
      assert(request instanceof GetObjectCommand);
      if (VersionId) assert.equal(VersionId, "version-1");
      const bytes = objects.get(Key);
      return {
        Body: Readable.from([bytes]),
        ContentLength: bytes.byteLength,
        VersionId: "version-1",
      };
    },
  };
  return {
    objects,
    requests,
    client,
    store: new S3Payloads(client, { bucket: "frames", maxBytes }),
  };
}
test("large state uses a pinned, retry-safe reference in a real SQLite transition", async (t) => {
  const { store, requests } = fixture();
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  const actorDef = {
    version: "pointer",
    initial: null,
    reduce: (_, ref) => ref,
  };
  const body = Buffer.alloc(512 * 1024, 42);
  const ref = await store.put(actor, body);
  const send = (value) =>
    invoke(db, actorDef, actor, "command", value, "operator");
  const first = await send(ref);
  const again = await send(await store.put(actor, body));
  assert.equal(first.hash, again.hash);
  const replayed = replay(actorDef, await history(db, actor));
  assert.deepEqual(await store.read(actor, replayed), body);
  assert.equal(requests.at(-1).VersionId, "version-1");
});
test("reject corrupted content, scope changes, missing versioning and oversized reads", async () => {
  const { store, client, objects, requests } = fixture(5);
  const ref = await store.put(actor, Buffer.from("hello"));
  const count = requests.length;
  await assert.rejects(store.read("tenant:other/frame", ref));
  await assert.rejects(store.put(actor, Buffer.alloc(6)));
  assert.equal(requests.length, count);
  objects.set(ref.key, Buffer.from("other"));
  await assert.rejects(store.read(actor, ref), /checksum/);
  await assert.rejects(store.put(actor, Buffer.from("hello")), /checksum/);
  objects.set(ref.key, Buffer.from("longer"));
  await assert.rejects(store.read(actor, ref), /size/);
  client.send = async () => ({ VersionId: "null" });
  await assert.rejects(store.put(actor, Buffer.from("hi")), /version/i);
  client.send = async () => ({
    VersionId: "version-1",
    Body: Readable.from([Buffer.from("longer")]),
  });
  await assert.rejects(store.read(actor, ref), /size/);
});
test("orphan review skips all live and recent references and sends no delete request", async () => {
  const { store, requests } = fixture();
  const [used, old, recent] = await Promise.all(
    ["used", "old", "recent"].map((x) => store.put(actor, Buffer.from(x))),
  );
  const count = requests.length;
  const inventory = [
    { ref: used, uploadedAt: 1 },
    { ref: old, uploadedAt: 2 },
    { ref: recent, uploadedAt: 4 },
  ];
  assert.deepEqual(store.orphanCandidates(actor, inventory, [used], 3), [old]);
  assert.equal(requests.length, count);
});
