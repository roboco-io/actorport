#!/usr/bin/env node
// Developer-only comparison of the fixed RFC 0001 assignment.
const { execFileSync, spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { resolve } = require("node:path");
const assert = require("node:assert/strict");

const cwd = resolve(__dirname, "..");
const engines = ["rust", "typescript", "python", "go", "java", "wasm"];
const requested = process.argv[2] ?? "all";
if (
  process.argv.length > 3 ||
  (requested !== "all" && !engines.includes(requested))
) {
  console.error(
    "Usage: node protocol/demo.cjs [all|" + engines.join("|") + "]",
  );
  process.exit(2);
}
const run = (file, args, extra = {}) =>
  execFileSync(file, args, {
    cwd,
    encoding: "utf8",
    timeout: 180000,
    env: { ...process.env, ...extra },
  }).trim();
const temp = mkdtempSync(resolve(tmpdir(), "actorport-comparison-"));
function prepare(engine) {
  const config = {
    ACTORPORT_COUNTER_ENGINE: engine,
    ACTORPORT_INTERPRETER: process.execPath,
    ACTORPORT_ARTIFACT_HASH: "a".repeat(64),
  };
  switch (engine) {
    case "python":
      config.ACTORPORT_INTERPRETER = run("python3", [
        "-c",
        "import sys;print(sys.executable)",
      ]);
      break;
    case "java": {
      const settings = spawnSync(
        "java",
        ["-XshowSettings:properties", "-version"],
        { encoding: "utf8", timeout: 10000 },
      );
      const home = settings.stderr?.match(/java.home = (.+)/)?.[1].trim();
      if (!home || settings.status !== 0) throw Error("JDK 21 is required");
      run(resolve(home, "bin/javac"), [
        "--release",
        "21",
        "-d",
        temp,
        "protocol/java/Counter.java",
      ]);
      config.ACTORPORT_JAVA = resolve(home, "bin/java");
      config.ACTORPORT_CLASSES = temp;
      break;
    }
    case "wasm":
    case "go": {
      const wasm = engine === "wasm";
      const file = resolve(temp, wasm ? "counter.wasm" : "counter");
      run("go", ["build", "-o", file, "protocol/go/main.go"], {
        GOTOOLCHAIN: "local",
        GOPROXY: "off",
        ...(wasm ? { GOOS: "wasip1", GOARCH: "wasm" } : {}),
      });
      if (wasm) config.ACTORPORT_WASM = file;
      else config.ACTORPORT_INTERPRETER = file;
      break;
    }
  }
  return config;
}

try {
  const build = run("cargo", [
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
  ]);
  const { executable } = build
    .split("\n")
    .map(JSON.parse)
    .find((x) => x.target?.name === "actorport-counter" && x.executable);
  const input = readFileSync(resolve(__dirname, "counter-event.json"));
  const expected = {
    binding: JSON.parse(input).binding,
    ...require("./counter-worker.json").find((x) => x.id === "add").reply,
  };
  const selected = requested === "all" ? engines : [requested];
  let reply;
  for (const engine of selected) {
    const output = execFileSync(executable, ["--local"], {
      cwd,
      input,
      env: { ...process.env, ...prepare(engine) },
      timeout: 15000,
    });
    reply = JSON.parse(output);
    assert.deepEqual(reply, expected, engine);
  }
  console.log(JSON.stringify({ engines: selected, reply }));
} finally {
  rmSync(temp, { recursive: true, force: true });
}
