const test = require("node:test");
const assert = require("node:assert/strict");
const { LocalStore } = require("../dist/local");
const { invoke, history } = require("../dist");
const { execute, fetchHistory } = require("../dist/service");
const { CloudStore } = require("../dist/aws");
const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { authorizer } = require("../dist/identity");
const { generateKeyPair, SignJWT } = require("jose");

const actor = "counter";
const def = { version: "one", initial: "", reduce: (_, n) => "x".repeat(n) };
const dbFor = async (t, id = actor, n = 24) => {
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  for (let i = 0; i < n; i++)
    await invoke(db, def, id, String(i), 280000, "tester");
  return db;
};
const read = (db, page, id = actor) =>
  execute(db, def, { op: "history", actor: id, page });

test("large exports stay bounded, anchor the first head and reject gaps and actor switches", async (t) => {
  const db = await dbFor(t);
  const expected = await history(db, actor);
  assert.ok(Buffer.byteLength(JSON.stringify(expected)) > 6 * 1024 * 1024);
  const first = await read(db, true);
  assert.ok(first.next);
  await invoke(db, def, actor, "new", 1, "tester");
  let pages = 0;
  const result = await fetchHistory(actor, async (page) => {
    const res = pages++ === 0 ? first : await read(db, page);
    assert.ok(Buffer.byteLength(JSON.stringify(res)) <= 1024 * 1024);
    return res;
  });
  assert.deepEqual(result, expected);
  assert.ok(pages > 1);
  await assert.rejects(read(db, first.next, "other"), /cursor/i);
  await assert.rejects(read(db, { ...first.next, after: 0 }), /cursor/i);
  await assert.rejects(
    read(db, { ...first.next, hash: "0".repeat(64) }),
    /cursor|head/i,
  );
  await assert.rejects(
    fetchHistory(actor, async () => ({ ...first, next: null })),
    /history/i,
  );
  await assert.rejects(
    fetchHistory(actor, async () => first),
    /history/i,
  );
  db.db
    .prepare("DELETE FROM records WHERE k=?")
    .run("v" + String(first.entries.length + 1).padStart(16, "0"));
  await assert.rejects(read(db, first.next), /history/i);
});
test("empty and legacy reads preserve arrays, reject a legacy cross-actor response", async (t) => {
  const db = await dbFor(t, actor, 1);
  const original = await read(db, undefined);
  assert.equal(original.length, 1);
  assert.deepEqual(await fetchHistory(actor, async () => original), original);
  assert.deepEqual(await fetchHistory("none", (p) => read(db, p, "none")), []);
  await assert.rejects(
    fetchHistory("another", async () => original),
    /history/i,
  );
});
test("authorization rechecks the qualified actor on every page", async (t) => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const cfg = {
    issuer: "https://example.org",
    audience: "test",
    jwksUri: "https://example.org/keys",
  };
  const auth = authorizer(cfg, async () => publicKey);
  const token = (tenant) =>
    new SignJWT({ tenant, permissions: ["history:counter"] })
      .setProtectedHeader({ alg: "RS256", kid: "one" })
      .setIssuedAt()
      .setIssuer(cfg.issuer)
      .setAudience(cfg.audience)
      .setSubject("test")
      .setExpirationTime("5m")
      .sign(privateKey);
  const db = await dbFor(t, "tenant:red/counter", 5);
  const send = async (tenant, page) =>
    execute(
      db,
      def,
      await auth({ actor, op: "history", token: await token(tenant), page }),
    );
  const first = await send("red", true);
  assert.ok(first.next);
  await assert.rejects(send("blue", first.next), /cursor/i);
  assert.equal((await send("red", first.next)).next, null);
});
test("unpaged DynamoDB reads reject excess rows and bytes instead of truncating", async (t) => {
  const db = new CloudStore("synthetic");
  const query = t.mock.method(DynamoDBClient.prototype, "send");
  for (const [size, rows] of [
    [1, 4100],
    [280000, 16],
  ]) {
    const item = {
      data: { S: JSON.stringify("x".repeat(size)) },
      k: { S: "a" },
    };
    let remaining = rows,
      requests = 0;
    query.mock.mockImplementation(async () => {
      const count = Math.min(remaining, size === 1 ? 1000 : 3);
      remaining -= count;
      assert.ok(++requests < 10);
      return {
        Items: Array(count).fill(item),
        LastEvaluatedKey: remaining ? { k: { S: "a" + remaining } } : undefined,
      };
    });
    await assert.rejects(db.list(actor, "a"), /limit/i);
  }
});

test("service refuses merged attempts beyond the response cap", async (t) => {
  const db = await dbFor(t, actor, 0);
  const row = {
    id: "one",
    caller: "alice",
    requestHash: "a".repeat(64),
    time: new Date().toISOString(),
  };
  const items = Object.fromEntries(
    Array.from({ length: 4097 }, (_, i) => [
      "i" + i,
      { ...row, attempt: String(i) },
    ]),
  );
  await db.insert(actor, items);
  await assert.rejects(
    execute(db, def, { op: "attempts", actor }),
    /Attempts response limit/,
  );
});
