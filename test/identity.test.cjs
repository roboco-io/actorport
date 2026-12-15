const { sign } = require("node:crypto");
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
  const settings = { ...c };
  const authorize = authorizer(settings, async () => publicKey);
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
  const operations = ["call", "history", "attempts", "check-empty"];
  const blank = await token({
    sub: " \t\u00a0",
    permissions: operations.map((op) => op + ":counter"),
  });
  for (const op of operations)
    await assert.rejects(run({ ...request, op, token: blank }), /Unauthorized/);

  // JSON numbers can overflow to infinity even in a signed token.
  const [header, payload] = request.token.split(".");
  const claims = JSON.parse(Buffer.from(payload, "base64url"));
  for (const dates of [
    { exp: JSON.rawJSON("1e400") },
    { nbf: JSON.rawJSON("-1e400") },
  ]) {
    const raw = JSON.stringify({
      ...claims,
      ...dates,
      permissions: operations.map((op) => op + ":counter"),
    });
    const data = header + "." + Buffer.from(raw).toString("base64url");
    const signature = sign("sha256", Buffer.from(data), privateKey);
    const overflow = data + "." + signature.toString("base64url");
    for (const op of operations)
      await assert.rejects(
        run({ ...request, op, token: overflow }),
        /Unauthorized/,
      );
  }

  const malformed = await token({
    permissions: [...operations.map((op) => op + ":counter"), null],
  });
  for (const op of operations)
    await assert.rejects(
      run({ ...request, token: malformed, op }),
      /Unauthorized/,
    );

  const shared = await token({
    aud: ["other-service", c.audience],
    permissions: ["call:counter", "history:counter", "attempts:counter"],
  });
  for (const op of ["call", "history", "attempts"])
    await assert.rejects(
      run({ ...request, token: shared, op }),
      /Unauthorized/,
    );

  // A one-character tenant leaves room for a 191-character actor.
  const longest = "x".repeat(191);
  const boundary = await token({
    tenant: "a",
    permissions: ["history:" + longest],
  });
  assert.deepEqual(
    await run({ ...request, actor: longest, op: "history", token: boundary }),
    [],
  );

  const command = { add: [5] };
  const verifying = authorize({ ...request, command });
  command.add[0] = 9;
  assert.deepEqual((await verifying).command, { add: [5] });

  const result = await run(request);
  const retry = await token({ aud: [c.audience] });
  // Configuration changes during verification must not relabel a retry.
  const pending = run({ ...request, token: retry });
  settings.issuer = "https://other.example.org";
  settings.audience = "other-service";
  settings.jwksUri = "https://other.example.org/keys";
  assert.deepEqual(await pending, result);
  for (const claims of [
    { iss: settings.issuer },
    { aud: settings.audience },
    { iss: settings.issuer, aud: settings.audience },
  ])
    await assert.rejects(
      run({ ...request, op: "history", token: await token(claims) }),
      /Unauthorized/,
    );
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

  // A restore can place a valid transition under the wrong partition key.
  const blue = { ...request, token: await token({ tenant: "blue" }) };
  const history = { ...blue, op: "history" };
  assert.ok(
    await db.insert("tenant:green/counter", { v0000000000000001: result }),
  );
  await assert.rejects(
    run({ ...history, token: await token({ tenant: "green" }) }),
    /History actor mismatch/,
  );
  // A restore can also relabel a foreign entry to match its destination.
  const relabeled = { ...result, actor: "tenant:gold/counter" };
  assert.ok(await db.insert(relabeled.actor, { v0000000000000001: relabeled }));
  await assert.rejects(
    run({ ...history, token: await token({ tenant: "gold" }) }),
    /Invalid history at version 1/,
  );
  assert.deepEqual(await db.list(relabeled.actor, "v"), [relabeled]);
  const first = await run(blue);
  const second = await run({ ...request, id: "2", command: 7 });
  assert.ok(await db.insert(first.actor, { v0000000000000002: second }));
  await assert.rejects(run(history), /History actor mismatch/);
  assert.deepEqual(await run(blue), first);
  assert.deepEqual(await db.list(first.actor, "v"), [first, second]);
  assert.deepEqual(await run({ ...request, op: "history" }), [result, second]);
  assert.deepEqual((await readAttempts("blue")).map((a) => a.outcome).sort(), [
    "committed",
    "duplicate",
  ]);

  // Moving a valid head preserves the hash chain but breaks version lookups.
  const move = db.db.prepare("UPDATE records SET k=? WHERE actor=? AND k=?");
  const correct = "v0000000000000002";
  const misplaced = "v0000000000000004";
  const next = { ...request, id: "3", command: 1 };
  assert.equal(move.run(misplaced, result.actor, correct).changes, 1);
  await assert.rejects(
    run({ ...request, op: "history" }),
    /History key mismatch/,
  );
  await assert.rejects(run(next), /History key mismatch/);
  assert.deepEqual(await db.list(result.actor, "v"), [result, second]);
  assert.equal(await db.get(result.actor, "c3"), undefined);
  assert.equal(move.run(correct, result.actor, misplaced).changes, 1);

  // An attempts-only grant must never return restored history payloads.
  const [intake] = await db.list(result.actor, "i");
  for (const [tenant, key, row] of [
    ["amber", "i" + first.attempt, intake],
    ["violet", "a" + first.attempt, red[0]],
    ["green", "a" + result.attempt, result],
    ["yellow", "i" + intake.attempt, { ...intake, command: result.command }],
    ["orange", "a" + red[0].attempt, { ...red[0], state: result.state }],
    [
      "silver",
      "a" + intake.attempt,
      { ...intake, outcome: JSON.stringify(result) },
    ],
    ["pink", "i" + intake.attempt, { ...intake, time: JSON.stringify(result) }],
    ["black", "a" + intake.attempt, { ...intake, outcome: "unresolved" }],
    ["gray", "a" + intake.attempt, { ...intake, outcome: "committed" }],
    [
      "white",
      "a" + intake.attempt,
      { ...intake, outcome: "committed", version: 0 },
    ],
    [
      "cyan",
      "a" + intake.attempt,
      { ...intake, outcome: "duplicate", version: 1 },
    ],
    ["purple", "i" + intake.attempt, { ...intake, caller: result }],
  ]) {
    const actor = "tenant:" + tenant + "/counter";
    assert.ok(await db.insert(actor, { [key]: row }));
    await assert.rejects(readAttempts(tenant), /Attempt integrity failure/);
    assert.deepEqual(await db.get(actor, key), row);
  }
  assert.deepEqual(await run(request), result);
  assert.deepEqual(await run({ ...request, op: "history" }), [result, second]);
  const third = await run(next);
  assert.equal(third.state, 13);
  assert.deepEqual(await run(next), third);
  assert.deepEqual(await run({ ...request, op: "history" }), [
    result,
    second,
    third,
  ]);
  assert.deepEqual(
    (await readAttempts("red"))
      .filter((a) => a.id === "3")
      .map((a) => a.outcome)
      .sort(),
    ["committed", "duplicate", "unresolved"],
  );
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
    const sign = (headerKid, overrides = {}) =>
      new SignJWT({
        tenant: "red",
        sub: "alice",
        iss: config.issuer,
        aud: config.audience,
        iat: Math.floor(now / 1000),
        exp: Math.floor(now / 1000) + 1800,
        permissions: ["call:x", "history:x", "attempts:x", "check-empty:x"],
        ...overrides,
      })
        .setProtectedHeader({ alg: "RS256", kid: headerKid })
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

  // Invalid targets must not start the key refresh cooldown.
  const invalidTargets = [
    { op: "call", actor: "bad actor" },
    { op: "history", actor: null },
    { op: "attempts", actor: "x".repeat(201) },
    { op: "check-empty", actor: "" },
    { op: "unknown", actor: "x" },
  ];
  for (const target of invalidTargets)
    await assert.rejects(
      authorize({ ...target, id: "one", command: 5, token: old.token }),
      /Unauthorized/,
    );
  assert.equal(fetchKeys.mock.callCount(), 0);

  // A lone matching RSA key must not make a missing key ID work until rollover.
  for (const kid of [undefined, null, 42, "", " "]) {
    const token = await old.sign(kid);
    for (const op of ["call", "history", "attempts", "check-empty"])
      await assert.rejects(run({ token }, op), /Unauthorized/);
  }
  assert.equal(fetchKeys.mock.callCount(), 0);
  assert.deepEqual(await run(old, "history"), []);
  assert.deepEqual(await run(old, "attempts"), []);

  for (const op of ["history", "attempts", "check-empty"])
    assert.equal(
      (await authorize({ token: old.token, actor: "x", op })).op,
      op,
    );

  const first = await run(old);
  assert.equal(first.state, 5);
  elapsed = 29_999;
  await assert.rejects(run(next), /Unauthorized/);
  assert.equal(fetchKeys.mock.callCount(), 1);
  elapsed = 30_000;
  // Tokens outside their validity window must leave the refresh available.
  const seconds = Math.floor(now / 1000);
  for (const claims of [
    { exp: seconds },
    { nbf: seconds + 900 },
    { iat: seconds + 900 },
    { iat: seconds - 3601 },
  ]) {
    const token = await next.sign("next", claims);
    for (const op of ["call", "history", "attempts", "check-empty"])
      await assert.rejects(run({ token }, op), /Unauthorized/);
    assert.equal(fetchKeys.mock.callCount(), 1);
  }
  // Grants for another actor or operation must not consume the refresh.
  for (const op of ["call", "history", "attempts", "check-empty"]) {
    for (const permissions of [
      [op + ":y"],
      [op === "call" ? "history:x" : "call:x"],
      [op + ":x", null],
      undefined,
    ]) {
      const token = await next.sign("next", { permissions });
      await assert.rejects(run({ token }, op), /Unauthorized/);
      assert.equal(fetchKeys.mock.callCount(), 1);
    }
  }
  // Invalid identities must leave the refresh available for rollover.
  const actor = "x".repeat(190); // tenant:red/ would exceed 200 characters.
  for (const op of ["call", "history", "attempts", "check-empty"]) {
    const token = await next.sign("next", { permissions: [op + ":" + actor] });
    await assert.rejects(
      authorize({ token, op, actor, id: "one", command: 5 }),
      /Unauthorized/,
    );
    assert.equal(fetchKeys.mock.callCount(), 1);
  }
  // Reject malformed principals and tokens for another service.
  for (const claims of [
    { tenant: undefined },
    { tenant: "bad/tenant" },
    { tenant: "x".repeat(65) },
    { sub: undefined },
    { sub: " " },
    { sub: 42 },
    { iss: "https://other.example.org" },
    { aud: "other" },
    { aud: ["other"] },
    { aud: [config.audience, "other"] },
  ]) {
    const token = await next.sign("next", claims);
    for (const op of ["call", "history", "attempts", "check-empty"])
      await assert.rejects(run({ token }, op), /Unauthorized/);
    assert.equal(fetchKeys.mock.callCount(), 1);
  }
  // Incomplete signed tokens must not delay publication of the new key.
  const [header, payload, signature] = next.token.split(".");
  for (const token of [header + "." + payload + ".", header + ".." + signature])
    for (const op of ["call", "history", "attempts", "check-empty"])
      await assert.rejects(run({ token }, op), /Unauthorized/);
  assert.equal(fetchKeys.mock.callCount(), 1);
  // A truncated RSA signature can still have canonical base64url encoding.
  const short = Buffer.from(signature, "base64url").subarray(0, 255);
  const truncated = `${header}.${payload}.${short.toString("base64url")}`;
  for (const op of ["call", "history", "attempts", "check-empty"])
    await assert.rejects(run({ token: truncated }, op), /Unauthorized/);
  assert.equal(fetchKeys.mock.callCount(), 1);
  // Malformed base64url must not consume the refresh before publication.
  for (const token of [
    old.token + "==",
    `${header}=.${payload}.${signature}`,
    `${header}.!.${signature}`,
    `${header}.${payload}.A`,
    `${header}.${payload}.${signature}=`,
  ])
    for (const op of ["call", "history", "attempts", "check-empty"])
      await assert.rejects(run({ token }, op), /Unauthorized/);
  assert.equal(fetchKeys.mock.callCount(), 1);
  // Canonical base64url can still carry malformed UTF-8 in the claims.
  const bytes = Buffer.from(payload, "base64url");
  const offset = bytes.indexOf("alice");
  assert.ok(offset >= 0);
  bytes[offset] = 0xff;
  const invalid = header + "." + bytes.toString("base64url") + "." + signature;
  for (const op of ["call", "history", "attempts", "check-empty"])
    await assert.rejects(run({ token: invalid }, op), /Unauthorized/);
  assert.equal(fetchKeys.mock.callCount(), 1);
  // Only JSON objects can carry JWT claims.
  for (const raw of ['{"sub":', "null", "[]", '"alice"', "1", "true"]) {
    const encoded = Buffer.from(raw).toString("base64url");
    const token = `${header}.${encoded}.${signature}`;
    for (const op of ["call", "history", "attempts", "check-empty"])
      await assert.rejects(run({ token }, op), /Unauthorized/);
    assert.equal(fetchKeys.mock.callCount(), 1);
  }
  const dates = JSON.parse(Buffer.from(payload, "base64url"));
  for (const field of ["iat", "exp", "nbf"]) {
    const raw = JSON.stringify({ ...dates, [field]: JSON.rawJSON("1e400") });
    const encoded = Buffer.from(raw).toString("base64url");
    const token = `${header}.${encoded}.${signature}`;
    await assert.rejects(run({ token }), /Unauthorized/);
    assert.equal(fetchKeys.mock.callCount(), 1);
  }
  // A blank ID just before publication must not restart the cooldown.
  await assert.rejects(run({ token: await old.sign(" ") }), /Unauthorized/);
  assert.equal(fetchKeys.mock.callCount(), 1);
  await assert.rejects(
    authorize({
      token: next.token,
      actor: "bad actor",
      op: "call",
      id: "one",
      command: 5,
    }),
    /Unauthorized/,
  );
  assert.equal(fetchKeys.mock.callCount(), 1);
  for (const id of [undefined, null, 42, "", "bad id", "x".repeat(201)])
    await assert.rejects(
      authorize({ token: next.token, actor: "x", op: "call", id, command: 5 }),
      /Unauthorized/,
    );
  assert.equal(fetchKeys.mock.callCount(), 1);
  // Even the shortest tenant cannot fit these actors. Avoid a premature refresh.
  for (const op of ["call", "history", "attempts", "check-empty"])
    for (const length of [192, 200])
      await assert.rejects(
        authorize({
          token: next.token,
          actor: "x".repeat(length),
          op,
          id: "one",
          command: 5,
        }),
        /Unauthorized/,
      );
  assert.equal(fetchKeys.mock.callCount(), 1);
  // A missing command cannot reach intake. It must not delay the new signer.
  const call = { actor: "x", op: "call", id: "one" };
  await assert.rejects(
    authorize({ ...call, token: next.token }),
    /Unauthorized/,
  );
  assert.equal(fetchKeys.mock.callCount(), 1);
  await assert.rejects(
    authorize({ ...call, token: old.token }),
    /Unauthorized/,
  );
  // JSON exponents can overflow even when the command is present.
  for (const command of [JSON.parse("1e400"), JSON.parse('{"add":[-1e400]}')]) {
    for (const token of [next.token, old.token]) {
      await assert.rejects(
        authorize({ ...call, token, command }),
        /Unauthorized/,
      );
      assert.equal(fetchKeys.mock.callCount(), 1);
    }
  }
  for (const command of [null, false, 0, ""])
    assert.equal(
      (await authorize({ ...call, token: old.token, command })).command,
      command,
    );
  keys = [old.jwk, next.jwk];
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

test("retained workers require a nonblank audience", () => {
  for (const audience of ["", " \t\u00a0", ["ap"]])
    assert.throws(
      () =>
        authorizer({
          issuer: "https://one.example",
          audience,
          jwksUri: "https://one.example/keys",
        }),
      /Missing identity audience/,
    );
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
    { jwksUri: "https:///keys" },
    { issuer: "https://one.example#" },
    { jwksUri: "https://@one.example/keys" },
    { issuer: "https://:@one.example" },
    { issuer: "https:one.example" },
    { jwksUri: "https:/one.example/keys" },
    { issuer: "https://\\one.example" },
    { jwksUri: "https://\n/keys" },
  ])
    assert.throws(
      () => authorizer({ ...config, ...patch }),
      /HTTPS identity endpoints/,
    );
  assert.doesNotThrow(() =>
    authorizer({ ...config, jwksUri: "https://one.example/@keys?key=%23" }),
  );
});

test("cutover checks only the authorized tenant and leaves both stores intact", async (t) => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const config = {
    issuer: "https://id.example.org",
    audience: "actorport",
    jwksUri: "https://id.example.org/keys",
  };
  const authorize = authorizer(config, async () => publicKey);
  const sign = (tenant, permissions) =>
    new SignJWT({
      tenant,
      permissions,
      sub: "alice",
      iss: config.issuer,
      aud: config.audience,
      exp: Math.floor(Date.now() / 1000) + 900,
    })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setIssuedAt()
      .sign(privateKey);
  const preview = new LocalStore(":memory:");
  const target = new LocalStore(":memory:");
  t.after(() => preview.close());
  t.after(() => target.close());
  const def = { version: "v1", initial: 0, reduce: (x, n) => x + n };
  const run = async (db, input) => execute(db, def, await authorize(input));
  const probe = {
    op: "check-empty",
    actor: "counter",
    tenant: "blue",
    token: await sign("red", ["check-empty:counter"]),
  };
  const call = {
    op: "call",
    actor: "counter",
    id: "one",
    command: 5,
    token: await sign("red", ["call:counter"]),
  };
  const actor = "tenant:red/counter";
  const old = await execute(preview, def, {
    ...call,
    actor,
    caller: "legacy",
    command: 10,
  });
  await assert.rejects(run(preview, probe), /Actor already has records/);
  await assert.rejects(
    run(target, { ...probe, actor: "other" }),
    /Unauthorized/,
  );
  await assert.rejects(
    run(target, { ...probe, token: call.token }),
    /Unauthorized/,
  );
  for (const op of ["call", "history", "attempts"])
    await assert.rejects(
      run(target, { ...call, op, token: probe.token }),
      /Unauthorized/,
    );

  assert.deepEqual(await run(target, probe), { actor, empty: true });
  const first = await run(target, call);
  assert.equal(first.version, 1);
  assert.equal(first.state, 5);
  await assert.rejects(run(target, probe), /Actor already has records/);
  assert.deepEqual(await run(target, call), first);
  assert.deepEqual(
    await run(target, {
      ...probe,
      token: await sign("blue", ["check-empty:counter"]),
    }),
    { actor: "tenant:blue/counter", empty: true },
  );
  for (const [db, entry, outcomes] of [
    [preview, old, ["committed"]],
    [target, first, ["committed", "duplicate"]],
  ]) {
    assert.deepEqual(await db.list(actor, "v"), [entry]);
    const rows = await execute(db, def, { op: "attempts", actor });
    assert.deepEqual(rows.map((a) => a.outcome).sort(), outcomes);
  }

  const scan = {
    ...probe,
    op: "check-receipts",
    token: await sign("red", ["check-receipts:counter"]),
  };
  const head = { actor, version: 1, hash: first.hash };
  assert.deepEqual(await run(target, scan), head);
  await assert.rejects(
    run(target, { ...scan, actor: "other" }),
    /Unauthorized/,
  );
  await assert.rejects(
    run(target, { ...scan, token: probe.token }),
    /Unauthorized/,
  );
  for (const op of ["history", "attempts", "call", "check-empty"])
    await assert.rejects(
      run(target, { ...call, op, token: scan.token }),
      /Unauthorized/,
    );
  await assert.rejects(
    run(target, {
      ...scan,
      token: await sign("blue", ["check-receipts:counter"]),
    }),
    /Empty history/,
  );
});

test("each stored record type independently blocks a fresh cutover", async (t) => {
  const { checkEmpty } = require("../dist");
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  for (const prefix of ["v", "c", "i", "a"]) {
    const actor = "partial-" + prefix;
    await db.insert(actor, { [prefix + "1"]: {} });
    await assert.rejects(checkEmpty(db, actor), /Actor already has records/);
  }
});

test("an unknown restored key blocks cutover only for its own actor", async (t) => {
  const { checkEmpty } = require("../dist");
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  const actor = "tenant:red/counter";
  await db.insert(actor, { "V0000000000000001": { state: 7 } });
  const other = "tenant:blue/counter";
  assert.deepEqual(await checkEmpty(db, other), { actor: other, empty: true });
  await assert.rejects(checkEmpty(db, actor), /Actor already has records/);
  assert.deepEqual(await db.get(actor, "V0000000000000001"), { state: 7 });
});

test("cutover requires a store that checks the entire partition", async (t) => {
  const { checkEmpty } = require("../dist");
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  db.hasRecords = undefined;
  await assert.rejects(checkEmpty(db, "x"), /Store cannot check/);
});
