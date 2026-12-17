const test = require("node:test");
const { execFileSync } = require("node:child_process");
const { resolve } = require("node:path");

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const {
  readFileSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
} = require("node:fs");
const { tmpdir } = require("node:os");
const root = resolve(__dirname, "..");
const event = require("../protocol/counter-event.json");
const python = execFileSync(
  "python3",
  ["-c", "import sys;print(sys.executable)"],
  { encoding: "utf8" },
).trim();

const engines = ["typescript", "python", "go", "java", "wasm"];
let wasmReducer;
let javaEnv;
let goReducer;
let executable;
test.before((t) => {
  const cwd = resolve(__dirname, "..");
  const build = execFileSync(
    "cargo",
    [
      "build",
      "--offline",
      "--locked",
      "--manifest-path",
      "rust/Cargo.toml",
      "--features",
      "lambda",
      "--bin",
      "actorport-counter",
      "--message-format=json",
    ],
    { cwd, encoding: "utf8" },
  );
  executable = build
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .find(
      (row) => row.target?.name === "actorport-counter" && row.executable,
    ).executable;

  const dir = mkdtempSync(resolve(tmpdir(), "actorport-go-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  goReducer = resolve(dir, "counter");
  const env = {
    ...process.env,
    GOCACHE: resolve(dir, "cache"),
    GOTOOLCHAIN: "local",
    GOPROXY: "off",
    ACTORPORT_ARTIFACT_HASH: "a".repeat(64),
    ACTORPORT_COUNTER_ENGINE: "rust",
  };
  execFileSync(process.execPath, ["protocol/java/check.cjs", executable], {
    cwd,
    env,
  });
  const buildGuest = (name, source) => {
    const path = resolve(dir, name + ".wasm");
    execFileSync("go", ["build", "-o", path, source], {
      cwd,
      env: { ...env, GOOS: "wasip1", GOARCH: "wasm" },
    });
    return path;
  };
  const check = buildGuest("check", "protocol/wasm/check.go");
  execFileSync(
    process.execPath,
    ["protocol/wasm/check.cjs", executable, check],
    {
      cwd,
      env,
    },
  );
  wasmReducer = buildGuest("counter", "protocol/go/main.go");
  const settings = spawnSync(
    "java",
    ["-XshowSettings:properties", "-version"],
    { encoding: "utf8" },
  );
  const home = settings.stderr.match(/java.home = (.+)/)[1].trim();
  javaEnv = {
    ACTORPORT_JAVA: resolve(home, "bin/java"),
    ACTORPORT_CLASSES: dir,
  };
  execFileSync(
    resolve(home, "bin/javac"),
    ["--release", "21", "-d", dir, "protocol/java/Counter.java"],
    { cwd },
  );
  execFileSync("go", ["run", "protocol/go/check/main.go", executable], {
    cwd,
    env,
  });
  execFileSync("go", ["build", "-o", goReducer, "protocol/go/main.go"], {
    cwd,
    env,
  });
});

test("Python and TypeScript check the same Rust counter worker", () => {
  const cwd = root;
  const env = { ...process.env, ACTORPORT_ARTIFACT_HASH: "a".repeat(64) };
  execFileSync("python3", ["-B", "protocol/counter_check.py", executable], {
    cwd,
    env,
  });
  execFileSync(process.execPath, ["protocol/counter_check.mts", executable], {
    cwd,
    env,
  });
});

function interpreter(engine) {
  if (engine === "go") return goReducer;
  return engine === "python" ? python : process.execPath;
}

for (const engine of ["go", "java", "wasm"])
  test(engine + " rejects malformed assignment frames without output", () => {
    const body = Buffer.from(JSON.stringify(event));
    const header = Buffer.alloc(4);
    header.writeUInt32BE(body.length);
    const valid = Buffer.concat([header, body]);
    for (const input of [
      Buffer.alloc(3),
      Buffer.alloc(4),
      Buffer.alloc(4, 255),
      valid.subarray(0, -1),
      Buffer.concat([valid, valid]),
      Buffer.from([0, 0, 0, 1, 123]),
    ]) {
      const result = spawnSync(
        interpreter(engine),
        engine === "java"
          ? [
              "protocol/java/bridge.mts",
              javaEnv.ACTORPORT_JAVA,
              javaEnv.ACTORPORT_CLASSES,
            ]
          : engine === "wasm"
            ? ["protocol/wasm/run.cjs", wasmReducer]
            : [],
        { cwd: root, input, timeout: 5000 },
      );
      assert.equal(result.status, 1, String(result.error));
      assert.equal(result.stdout.length, 0);
    }
  });

function invoke(engine, input, cwd = root, program = interpreter(engine)) {
  return spawnSync(executable, ["--local"], {
    cwd,
    input,
    encoding: "utf8",
    timeout: 5000,
    env: {
      ...process.env,
      ACTORPORT_ARTIFACT_HASH: "a".repeat(64),
      ...javaEnv,
      ACTORPORT_WASM: wasmReducer,
      ACTORPORT_COUNTER_ENGINE: engine,
      ACTORPORT_INTERPRETER: program,
    },
  });
}

test("isolated reducers replay committed histories and ordered plans without delivery", () => {
  for (const history of require("../protocol/counter.json")) {
    const replay = (engine) => {
      let state = 0;
      const replies = [];
      for (const [
        id,
        caller,
        input,
        outcome,
        version,
        next,
        messages,
      ] of history) {
        if (outcome !== "committed") continue;
        const binding = {
          ...event.binding,
          commandId: id,
          attemptId: "a" + id,
          executionId: "e" + id,
          baseVersion: version - 1,
          stateHash: createHash("sha256")
            .update(JSON.stringify(state))
            .digest("hex"),
        };
        const result = invoke(
          engine,
          JSON.stringify({ ...event, state, caller, input, binding }),
        );
        assert.equal(result.status, 0, result.stderr);
        const reply = JSON.parse(result.stdout);
        assert.deepEqual(reply.binding, binding);
        assert.equal(reply.state, next);
        assert.deepEqual(
          reply.plan.map((d) => [d.operation, d.input]),
          messages,
        );
        replies.push(result.stdout);
        state = reply.state;
      }
      assert.equal(replies.length, 2);
      return replies;
    };
    const expected = replay("rust");
    for (const engine of engines) {
      assert.deepEqual(replay(engine), expected);
      assert.deepEqual(replay(engine), expected);
    }
  }
});

test("all engines agree on admission, rejection and proposal vectors", () => {
  const sample = readFileSync(
    resolve(root, "protocol/counter-event.json"),
    "utf8",
  );
  for (const v of require("../protocol/counter-worker.json")) {
    const input = v.replace ? sample.replace(...v.replace) : sample;
    for (const engine of engines) {
      const r = invoke(engine, input);
      assert.equal(r.status, v.error ? 1 : 0, v.id + r.stderr);
      if (v.error) {
        assert.equal(r.stdout, "");
        assert.equal(r.stderr.trim(), 'Error: "' + v.error + '"');
      } else {
        assert.deepEqual(JSON.parse(r.stdout), {
          binding: event.binding,
          ...v.reply,
        });
      }
    }
  }
});

test("all subprocesses match Rust at both integer-1 boundaries", () => {
  for (const state of [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]) {
    const stateHash = createHash("sha256").update(String(state)).digest("hex");
    for (const input of [0, Math.sign(state)]) {
      const request = JSON.stringify({
        ...event,
        binding: { ...event.binding, stateHash },
        state,
        input,
      });
      const expected = invoke("rust", request);
      assert.equal(expected.status, 0, expected.stderr);
      assert.equal(
        JSON.parse(expected.stdout).kind,
        input ? "reject" : "proposal",
      );
      for (const engine of engines) {
        const result = invoke(engine, request);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout, expected.stdout);
      }
    }
  }
});

function faultProxy(t, engine, fault) {
  const dir = mkdtempSync(resolve(tmpdir(), "actorport-fault-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const proxy = resolve(dir, "proxy.py");
  writeFileSync(
    proxy,
    "#!" +
      python +
      "\n" +
      readFileSync(resolve(root, "protocol/reply_fault.py"), "utf8"),
    { mode: 0o700 },
  );
  writeFileSync(
    resolve(dir, "proxy.json"),
    JSON.stringify([interpreter(engine), fault]),
  );
  return proxy;
}

for (const engine of engines) {
  test(
    engine + " replies fail closed after supersession or corruption",
    (t) => {
      for (const [fault, error] of [
        ["previous", "stale_reply"],
        ["truncate", "frame"],
        ["repeat", "trailing"],
        ["duplicate", "duplicate"],
        ["reverse", "policy"],
        ["reject", "policy"],
      ]) {
        const binding = { ...event.binding, executionId: "e2" };
        const input = JSON.stringify({ ...event, binding });
        const result = invoke(
          engine,
          input,
          root,
          faultProxy(t, engine, fault),
        );
        assert.equal(result.status, 1, fault + ": " + result.error);
        assert.equal(result.stdout, "", fault);
        assert.equal(result.stderr.trim(), 'Error: "' + error + '"', fault);
      }
    },
  );
}

test("a broken child cannot return a usable proposal", (t) => {
  const cwd = mkdtempSync(resolve(tmpdir(), "actorport-worker-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(resolve(cwd, "protocol"));
  const input = JSON.stringify(event);
  const valid = JSON.parse(invoke("rust", input).stdout);
  const frame = (reply) => {
    const data = Buffer.from(JSON.stringify(reply));
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    return Buffer.concat([size, data]);
  };
  const stale = {
    ...valid,
    binding: { ...valid.binding, executionId: "other" },
  };
  for (const [output, error] of [
    [Buffer.alloc(4), "size"],
    [Buffer.alloc(4, 255), "size"],
    [frame(valid).subarray(0, -1), "frame"],
    [Buffer.concat([frame(valid), frame(valid)]), "trailing"],
    [frame(stale), "stale_reply"],
    [frame({ ...valid, plan: valid.plan.slice().reverse() }), "policy"],
    [frame({ ...valid, state: 8, result: 8 }), "policy"],
    [frame(valid), "exit"],
  ]) {
    writeFileSync(
      resolve(cwd, "protocol/counter_process.py"),
      [
        "import os,sys",
        "sys.stdin.buffer.read()",
        "if 'ACTORPORT_ARTIFACT_HASH' in os.environ: raise SystemExit(2)",
        "sys.stdout.buffer.write(bytes.fromhex('" +
          output.toString("hex") +
          "'))",
        "raise SystemExit(" + (error === "exit" ? 1 : 0) + ")",
      ].join("\n"),
    );
    const result = invoke("python", input, cwd);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr.trim(), 'Error: "' + error + '"');
  }
});

test("all subprocesses handle warm Lambda Runtime API invocations", () => {
  for (const engine of engines) {
    execFileSync(
      python,
      ["scripts/rust-lambda.py", executable, "protocol/counter-event.json"],
      {
        cwd: root,
        timeout: 30000,
        stdio: "pipe",
        env: {
          ...process.env,
          ...javaEnv,
          ACTORPORT_WASM: wasmReducer,
          ACTORPORT_COUNTER_ENGINE: engine,
          ACTORPORT_INTERPRETER: interpreter(engine),
        },
      },
    );
  }
});

for (const engine of engines)
  test(
    "Lambda deadline stops a delayed " + engine + " reply",
    { timeout: 10000 },
    async (t) => {
      const proxy = faultProxy(t, engine, "delay");
      const server = require("node:http").createServer();
      t.after(() => {
        server.close();
        server.closeAllConnections();
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const result = new Promise((resolve, reject) => {
        server.on("request", (req, res) => {
          if (req.method === "GET") {
            res.writeHead(200, {
              "Lambda-Runtime-Aws-Request-Id": "one",
              "Lambda-Runtime-Deadline-Ms": String(Date.now() + 1500),
              "Lambda-Runtime-Invoked-Function-Arn": "test",
            });
            res.end(JSON.stringify(event));
          } else {
            let body = "";
            req.on("data", (chunk) => (body += chunk));
            req.on("end", () => {
              res.writeHead(202);
              res.end();
              resolve([req.url, body]);
            });
          }
        });
        const child = require("node:child_process").spawn(executable, [], {
          cwd: root,
          stdio: "ignore",
          env: {
            ...process.env,
            ACTORPORT_ARTIFACT_HASH: "a".repeat(64),
            ...javaEnv,
            ACTORPORT_WASM: wasmReducer,
            ACTORPORT_COUNTER_ENGINE: engine,
            ACTORPORT_INTERPRETER: proxy,
            AWS_LAMBDA_RUNTIME_API: "127.0.0.1:" + server.address().port,
            AWS_LAMBDA_FUNCTION_NAME: "counter",
            AWS_LAMBDA_FUNCTION_VERSION: "1",
            AWS_LAMBDA_FUNCTION_MEMORY_SIZE: "128",
          },
        });
        t.after(() => child.kill());
        child.once("error", reject);
        child.once("exit", () => reject(new Error("worker exited")));
      });
      const [path, body] = await result;
      assert.equal(path, "/2018-06-01/runtime/invocation/one/error");
      assert.equal(JSON.parse(body).errorMessage, "expired");
    },
  );

test("Java requires exactly two signed integer-1 operands", () => {
  const invalid = Buffer.alloc(16);
  invalid.writeBigInt64BE(1n << 53n, 8);
  for (const input of [Buffer.alloc(15), Buffer.alloc(17), invalid]) {
    const result = spawnSync(
      javaEnv.ACTORPORT_JAVA,
      ["-cp", javaEnv.ACTORPORT_CLASSES, "Counter"],
      { input, timeout: 5000 },
    );
    assert.equal(result.status, 1, String(result.error));
    assert.equal(result.stdout.length, 0);
  }
});
