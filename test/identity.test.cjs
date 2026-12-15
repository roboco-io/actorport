const { test } = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPair, SignJWT } = require("jose");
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
      .setProtectedHeader({ alg: "RS256" })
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
  const result = await run(request);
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
