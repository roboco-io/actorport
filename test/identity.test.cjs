const { test } = require("node:test");
const assert = require("node:assert/strict");
const { exportJWK, generateKeyPair, SignJWT } = require("jose");
const { authorizer } = require("../dist/identity");
const { execute } = require("../dist/service");
const { LocalStore } = require("../dist/local");

test("verified tenant and subject override caller labels on every operation", async (t) => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const c = {
    issuer: "https://id.example.org",
    audience: "actorport",
    jwksUri: "https://id.example.org/keys",
  };
  const authorize = authorizer(c, async () => publicKey);
  const token = (props = {}) =>
    new SignJWT({
      tenant: "red",
      sub: "alice",
      iss: c.issuer,
      aud: c.audience,
      exp: Math.floor(Date.now() / 1000) + 900,
      permissions: ["call:counter", "history:counter"],
      ...props,
    })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setIssuedAt()
      .sign(privateKey);
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  const def = { version: "v1", initial: 0, reduce: (x, n) => x + n };
  const request = {
    actor: "counter",
    op: "call",
    caller: "admin",
    tenant: "blue",
    id: "1",
    command: 5,
    token: await token(),
  };
  const run = async (input) => execute(db, def, await authorize(input));
  const shared = await token({
    aud: ["other-service", c.audience],
    permissions: ["call:counter", "history:counter", "attempts:counter"],
  });
  for (const op of ["call", "history", "attempts"])
    await assert.rejects(
      run({ ...request, token: shared, op }),
      /Unauthorized/,
    );

  const result = await run(request);
  const retry = await token({ aud: [c.audience] });
  assert.deepEqual(await run({ ...request, token: retry }), result);
  const readAttempts = async (tenant) =>
    run({
      ...request,
      op: "attempts",
      token: await token({ tenant, permissions: ["attempts:counter"] }),
    });
  const red = await readAttempts("red");
  assert.deepEqual(red.map((a) => a.outcome).sort(), [
    "committed",
    "duplicate",
  ]);
  assert.equal(
    red.find((a) => a.outcome === "committed").attempt,
    result.attempt,
  );
  assert.deepEqual(await readAttempts("blue"), []);
  assert.match(result.caller, /^subject:[a-f0-9]{64}$/);
  assert.equal(result.actor, "tenant:red/counter");
  assert.deepEqual(
    await run({
      ...request,
      op: "history",
      token: await token({ tenant: "blue" }),
    }),
    [],
  );
  assert.equal((await run({ ...request, op: "history" })).length, 1);
  for (const patch of [
    { op: "attempts" },
    { actor: "different" },
    { token: null },
    { token: await token({ exp: 1 }) },
    { token: await token({ tenant: "red/x" }) },
    { token: await token({ aud: "wrong" }) },
    { token: await token({ iss: "https://unauthorized.example" }) },
  ])
    await assert.rejects(run({ ...request, ...patch }), /Unauthorized/);
});

test("a warm worker refreshes signing keys without repeating a transition", async (t) => {
  const config = {
    issuer: "https://id.example.org",
    audience: "actorport",
    jwksUri: "https://id.example.org/keys",
  };
  const now = Date.now();
  let elapsed = 0;
  t.mock.method(Date, "now", () => now + elapsed);
  async function signer(kid) {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const sign = (headerKid) =>
      new SignJWT({
        tenant: "red",
        sub: "alice",
        iss: config.issuer,
        aud: config.audience,
        exp: Math.floor(now / 1000) + 1800,
        permissions: ["call:x", "history:x", "attempts:x"],
      })
        .setProtectedHeader({ alg: "RS256", kid: headerKid })
        .setIssuedAt()
        .sign(privateKey);
    return {
      sign,
      token: await sign(kid),
      jwk: { ...(await exportJWK(publicKey)), kid },
    };
  }
  const old = await signer("old");
  const next = await signer("next");
  let keys = [old.jwk];
  const fetchKeys = t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url, config.jwksUri);
    if (!keys) throw Error("Issuer unavailable");
    return Response.json({ keys });
  });
  const authorize = authorizer(config);
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  const def = { version: "v1", initial: 0, reduce: (x, n) => x + n };
  const run = async ({ token }, op = "call") =>
    execute(
      db,
      def,
      await authorize({ token, op, actor: "x", id: "one", command: 5 }),
    );

  // A lone matching RSA key must not make a missing key ID work until rollover.
  for (const kid of [undefined, null, 42, "", " "]) {
    const token = await old.sign(kid);
    for (const op of ["call", "history", "attempts"])
      await assert.rejects(run({ token }, op), /Unauthorized/);
  }
  assert.deepEqual(await run(old, "history"), []);
  assert.deepEqual(await run(old, "attempts"), []);

  const first = await run(old);
  assert.equal(first.state, 5);
  keys = [old.jwk, next.jwk];
  elapsed = 29_999;
  await assert.rejects(run(next), /Unauthorized/);
  assert.equal(fetchKeys.mock.callCount(), 1);
  elapsed = 30_000;
  assert.deepEqual(await run(next), first);
  assert.equal(fetchKeys.mock.callCount(), 2);

  keys = [next.jwk];
  elapsed += 599_999;
  assert.deepEqual(await run(old, "history"), [first]);
  elapsed++;
  keys = null;
  await assert.rejects(run(old), /Unauthorized/);
  keys = [next.jwk];
  for (const op of ["call", "history", "attempts"])
    await assert.rejects(run(old, op), /Unauthorized/);
  assert.deepEqual(await run(next, "history"), [first]);
  const attempts = await run(next, "attempts");
  assert.deepEqual(attempts.map((a) => a.outcome).sort(), [
    "committed",
    "duplicate",
  ]);
  assert.equal(
    attempts.find((a) => a.outcome === "committed").attempt,
    first.attempt,
  );
  assert.equal(fetchKeys.mock.callCount(), 4);
});

test("retained identity requires one issuer and one JWKS URL as strings", () => {
  const config = {
    issuer: "https://one.example",
    audience: "ap",
    jwksUri: "https://one.example/keys",
  };
  for (const patch of [
    { issuer: [config.issuer, "https://two.example"] },
    { jwksUri: [config.jwksUri] },
  ])
    assert.throws(
      () => authorizer({ ...config, ...patch }),
      /HTTPS identity endpoints/,
    );
});
