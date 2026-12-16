const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync, execFile } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const cli = path.resolve(process.env.ACTORPORT_BIN || "dist/cli.js");
test("new users can create, recover, replay and verify offline", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ap-cli-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, "app");
  const run = (...args) =>
    execFileSync(process.execPath, [cli, ...args], {
      cwd,
      encoding: "utf8",
      stdio: "pipe",
    });
  execFileSync(process.execPath, [cli, "init", cwd]);
  const pkg = require("../package.json");
  const app = JSON.parse(
    fs.readFileSync(path.join(cwd, "package.json"), "utf8"),
  );
  assert.deepEqual(app.dependencies, { "@roboco/actorport": pkg.version });
  assert.ok(
    fs.readFileSync(path.join(cwd, "actor.ts"), "utf8").includes(pkg.name),
  );
  const invoke = (...args) => JSON.parse(run(...args));
  assert.equal(invoke("dev").state, 1);
  const cmd = ["call", "x", "a", '{"add":3,"scratchMiB":256}'];
  const first = invoke(...cmd);
  assert.equal(invoke(...cmd).hash, first.hash);
  const concurrent = require("node:util").promisify(execFile);
  await Promise.all(
    [1, 2, 3, 4].map((i) =>
      concurrent(process.execPath, [cli, "call", "x", "id" + i, '{"add":1}'], {
        cwd,
      }),
    ),
  );
  assert.equal(invoke("replay", "x").state, 7);
  assert.equal(invoke("replay", "x", "1").state, 3);
  assert.equal(invoke("attempts", "x").length, 6);
  fs.writeFileSync(path.join(root, "history.json"), run("history", "x"));
  run("keygen", "../key");
  fs.writeFileSync(
    path.join(root, "proof.json"),
    run("sign", "../history.json", "../key.private.pem"),
  );
  const logs = invoke("attempts", "x");
  fs.writeFileSync(path.join(root, "attempts.json"), JSON.stringify(logs));
  fs.renameSync(path.join(cwd, ".actorport"), path.join(root, "offline"));
  assert.equal(
    invoke("verify", "../history.json", "../proof.json", "../key.public.pem")
      .version,
    5,
  );
  const verify = [
    "verify",
    "../history.json",
    "../proof.json",
    "../key.public.pem",
    "../attempts.json",
  ];
  assert.equal(invoke(...verify).version, 5);
  const source = ["check-source", "x", ...verify.slice(1)];
  assert.deepEqual(invoke(...source), invoke(...verify));
  assert.throws(
    () => run("check-source", "y", ...verify.slice(1)),
    /Source actor mismatch/,
  );
  assert.throws(() => run(...source.slice(0, -1)), /Expected ACTOR/);
  const reconcile = ["reconcile", ...verify.slice(1)];
  assert.deepEqual(invoke(...reconcile), {
    head: invoke(...verify),
    unresolved: [],
  });
  for (const [outcome, extra] of [
    ["committed", { command: first.command }],
    ["duplicate", { state: first.state }],
  ]) {
    const changed = logs.map((log) =>
      log.outcome === outcome ? { ...log, ...extra } : log,
    );
    fs.writeFileSync(path.join(root, "extra.json"), JSON.stringify(changed));
    for (const args of [source, verify, reconcile])
      assert.throws(
        () => run(...args.slice(0, -1), "../extra.json"),
        /Invalid attempt metadata/,
      );
  }
  assert.throws(() => run(...reconcile.slice(0, -1)), /Expected HISTORY/);
  assert.equal(fs.existsSync(path.join(cwd, ".actorport")), false);
  fs.writeFileSync(path.join(root, "first.json"), JSON.stringify([first]));
  fs.writeFileSync(
    path.join(root, "prior.json"),
    run("sign", "../first.json", "../key.private.pem"),
  );
  assert.equal(invoke(...source, "../prior.json").version, 5);
  fs.writeFileSync(
    path.join(root, "initial.json"),
    JSON.stringify(logs.filter((log) => log.attempt === first.attempt)),
  );
  assert.throws(
    () =>
      run(
        "check-source",
        "x",
        "../first.json",
        "../prior.json",
        "../key.public.pem",
        "../initial.json",
        "../proof.json",
      ),
    /Stale checkpoint/,
  );
  // A misplaced saved checkpoint must not let a stale export pass.
  assert.throws(
    () =>
      run(
        "verify",
        "../first.json",
        "../prior.json",
        "../key.public.pem",
        "../initial.json",
        "../proof.json",
      ),
    /Expected HISTORY CHECKPOINT PUBLIC_KEY/,
  );
  const continuity = [
    "verify-continuity",
    ...verify.slice(1, 4),
    "../prior.json",
  ];
  assert.equal(invoke(...continuity, "../attempts.json").version, 5);
  assert.throws(
    () =>
      run(
        "verify-continuity",
        "../first.json",
        "../prior.json",
        "../key.public.pem",
        "../proof.json",
      ),
    /Stale checkpoint/,
  );
  fs.writeFileSync(path.join(root, "attempts.json"), "[]");
  assert.throws(
    () => run(...continuity, "../attempts.json"),
    /Missing committed attempt/,
  );
  assert.throws(() => run(...reconcile), /Missing committed attempt/);
  assert.throws(() => run(...source), /Missing committed attempt/);
  assert.throws(() => run(...verify), /Missing committed attempt/);
});

test("AWS calls reject overflowing numbers before loading the stack", (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "ap-aws-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const call = (command) =>
    execFileSync(process.execPath, [cli, "--aws", "call", "x", "a", command], {
      cwd,
      stdio: "pipe",
    });
  for (const command of ["1e400", '{"items":[-1e400]}'])
    assert.throws(() => call(command), /Only finite JSON data is supported/);
  // A real null and a finite exponent still reach the missing stack file.
  assert.throws(() => call('{"items":[null,1e300]}'), /stack\.json/);
});
test("installed Inspector reads local records without loading the actor or revealing command payloads", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ap-inspector-cli-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, "app");
  execFileSync(process.execPath, [cli, "init", cwd]);
  const run = (...args) =>
    execFileSync(process.execPath, [cli, ...args], {
      cwd,
      stdio: "pipe",
      encoding: "utf8",
    });
  run("call", "stock", "a", '{"add":3,"notes":"private input"}');
  run("call", "stock", "b", '{"add":4}');
  fs.writeFileSync(
    path.join(cwd, "actor.ts"),
    "throw Error('unexpected reducer execution')",
  );
  const file = path.join(cwd, ".actorport/history.sqlite");
  const before = fs.readFileSync(file);
  const html = run("inspect", "stock");
  assert.match(html, /ActorPort Inspector/);
  const snapshot = Buffer.from(
    html.match(/<template id="snapshot">([^<]+)<\/template>/)[1],
    "base64",
  ).toString();
  assert.deepEqual(
    JSON.parse(snapshot).entries.map((e) => e.state),
    [3, 7],
  );
  assert.doesNotMatch(snapshot, /private input/);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.throws(() => run("--aws", "inspect", "stock"), /local database/);
});
