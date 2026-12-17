const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const { LocalStore } = require("../dist/local");
const { invoke } = require("../dist");
const { ManagedS3Payloads } = require("../dist/payloads");
const {
  PutObjectCommand,
  ListObjectVersionsCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} = require("@aws-sdk/client-s3");
const actor = "tenant:red/frames";
const payload = Buffer.from("bytes");
function setup(t) {
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  const versions = new Map();
  const requests = [];
  let serial = 0;
  const client = {
    async send(request) {
      requests.push(request);
      const { Key, VersionId, Body, Prefix } = request.input;
      if (request instanceof PutObjectCommand) {
        if ([...versions.values()].some((i) => i.Key === Key))
          throw Object.assign(Error("exists"), { name: "PreconditionFailed" });
        const version = "v" + ++serial;
        versions.set(version, {
          Key,
          VersionId: version,
          LastModified: new Date(1000),
          Size: Body.length,
          Body,
        });
        return { VersionId: version };
      }
      if (request instanceof ListObjectVersionsCommand)
        return {
          IsTruncated: false,
          Versions: [...versions.values()].filter((i) =>
            i.Key.startsWith(Prefix),
          ),
        };
      const item = VersionId
        ? versions.get(VersionId)
        : [...versions.values()].find((i) => i.Key === Key);
      assert.equal(item.Key, Key);
      if (request instanceof GetObjectCommand)
        return {
          VersionId: item.VersionId,
          Body: Readable.from([item.Body]),
          ContentLength: item.Size,
        };
      assert(request instanceof DeleteObjectCommand);
      assert.ok(VersionId);
      versions.delete(VersionId);
      return { VersionId };
    },
  };
  const store = new ManagedS3Payloads(client, { bucket: "frames", store: db });
  const insert = db.insert.bind(db);
  async function crash() {
    db.insert = async () => {
      throw Error("lost pin");
    };
    await assert.rejects(store.put(actor, payload), /lost pin/);
    db.insert = insert;
  }
  return { db, store, client, crash, versions, requests };
}
test("dry run, actor isolation, recent versions, stale reference inventory", async (t) => {
  const { store, crash, versions, requests } = setup(t);
  await crash();
  assert.equal((await store.review("other")).candidates.length, 0);
  const review = await store.review(actor);
  assert.equal(review.candidates.length, 1);
  assert.equal(
    requests.filter((x) => x instanceof DeleteObjectCommand).length,
    0,
  );
  versions.get("v1").LastModified = new Date();
  assert.equal((await store.review(actor)).candidates.length, 0);
  await assert.rejects(store.collect(actor, review), /stale/i);
  versions.get("v1").LastModified = new Date(1000);
  await store.put(actor, payload);
  assert.equal((await store.review(actor)).candidates.length, 0);
  await assert.rejects(store.collect(actor, review), /stale/i);
  assert.equal(versions.size, 1);
});
test("pin wins during collection, or tombstone wins during upload retry", async (t) => {
  const { store, db, crash, versions } = setup(t);
  await crash();
  const plan = await store.review(actor);
  const write = db.insert.bind(db);
  let race = true;
  db.insert = async (...args) => {
    if (race) {
      race = false;
      await store.put(actor, payload);
    }
    return write(...args);
  };
  await assert.rejects(store.collect(actor, plan));
  assert.equal(versions.size, 1);
  const other = setup(t);
  await other.crash();
  const approve = await other.store.review(actor);
  const send = other.client.send.bind(other.client);
  other.client.send = async (request) => {
    if (request instanceof DeleteObjectCommand)
      await assert.rejects(other.store.put(actor, payload), /tombstone/i);
    return send(request);
  };
  await other.store.collect(actor, approve);
  assert.equal(other.versions.size, 0);
  assert.equal((await other.store.put(actor, payload)).versionId, "v2");
});
test("crash after fence requires fresh review and rechecks the exact version and bytes", async (t) => {
  const { store, client, versions, crash } = setup(t);
  await crash();
  const plan = await store.review(actor);
  const send = client.send.bind(client);
  client.send = (request) => {
    if (request instanceof DeleteObjectCommand) throw Error("interrupted");
    return send(request);
  };
  await assert.rejects(store.collect(actor, plan), /interrupted/);
  client.send = send;
  await assert.rejects(store.collect(actor, plan), /stale/i);
  const updated = await store.review(actor);
  versions.get("v1").Body = Buffer.from("wrong");
  await assert.rejects(store.collect(actor, updated), /checksum/);
  assert.equal(versions.size, 1);
  versions.get("v1").Body = payload;
  await store.collect(actor, await store.review(actor));
  assert.equal(versions.size, 0);
});
test("history and externally retained references protect unpinned uploads", async (t) => {
  const { store, crash, db, versions } = setup(t);
  await crash();
  const plan = await store.review(actor);
  const ref = plan.candidates[0];
  assert.equal((await store.review(actor, [ref])).candidates.length, 0);
  await invoke(
    db,
    { version: "v", initial: null, reduce: (_, x) => x },
    actor,
    "1",
    { nested: [ref] },
    "caller",
  );
  assert.equal((await store.review(actor)).candidates.length, 0);
  await assert.rejects(store.collect(actor, plan), /stale/i);
  assert.equal(versions.size, 1);
});
test("stale, modified and version-mismatched reviews never authorize deletion", async (t) => {
  const { crash, store, client, requests } = setup(t);
  await crash();
  const plan = await store.review(actor);
  await assert.rejects(
    store.collect(actor, { ...plan, reviewedAt: Date.now() - 700000 }),
    /Stale/,
  );
  await assert.rejects(
    store.collect(actor, { ...plan, candidates: [] }),
    /Stale/,
  );
  await assert.rejects(
    store.review(actor, [{ ...plan.candidates[0], versionId: "unlisted" }]),
    /inconsistent/,
  );
  const send = client.send.bind(client);
  client.send = async (req) => {
    const result = await send(req);
    if (req instanceof GetObjectCommand)
      return { ...result, VersionId: "wrong" };
    if (req instanceof ListObjectVersionsCommand && req.input.KeyMarker)
      throw Error("not expected");
    return result;
  };
  await assert.rejects(store.collect(actor, plan), /version mismatch/);
  client.send = async () => ({ IsTruncated: true, Versions: [] });
  await assert.rejects(store.review(actor), /cursor/);
  assert.equal(
    requests.filter((r) => r instanceof DeleteObjectCommand).length,
    0,
  );
});
