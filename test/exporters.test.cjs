const assert = require("node:assert/strict");
const { test } = require("node:test");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, rmSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { tmpdir } = require("node:os");
const {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} = require("@opentelemetry/sdk-trace-base");
const { traceObserver } = require("../dist/exporters");
const { invoke } = require("../dist");
const { LocalStore } = require("../dist/local");

test("trace SDK emits independent spans without raw input or reducer errors", async (t) => {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({
    spanProcessors: [new SimpleSpanProcessor(exporter)],
  });
  t.after(() => provider.shutdown());
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  const def = {
    version: "one",
    initial: 0,
    reduce: (_, cmd) => {
      if (cmd.fail) throw Error("private-message");
      return 2;
    },
  };
  const call = (id, fail = false) =>
    invoke(
      db,
      def,
      "private-actor",
      id,
      { value: "private-data", fail },
      "private-caller",
      traceObserver(provider.getTracer("ap-test")),
    );
  await call("private-id");
  await call("private-id");
  await assert.rejects(call("private-fail", true));
  await provider.forceFlush();
  const spans = exporter.getFinishedSpans();
  const attrs = spans.map((s) => s.attributes);
  assert.deepEqual(
    attrs.map((a) => a["actorport.outcome"]),
    ["committed", "duplicate", "rejected"],
  );
  assert.equal(
    attrs[0]["actorport.command.hash"],
    attrs[1]["actorport.command.hash"],
  );
  assert.notEqual(
    attrs[0]["actorport.attempt.id"],
    attrs[1]["actorport.attempt.id"],
  );
  assert.doesNotMatch(JSON.stringify(attrs), /private-/);
  assert.ok(
    spans.every((s) => s.name === "actorport.command" && s.duration[0] >= 0),
  );
});
test("EMF exposes worker metrics only and preserves a single dimension", () => {
  const log = execFileSync(
    process.execPath,
    [
      "-e",
      `
 const {cloudObserver}=require('./dist/exporters')
 cloudObserver({outcome:"error",commandHash:"hash",attemptId:"attempt",integrityFailure:true,unresolved:true,readMs:1,reduceMs:2,commitMs:3,durationMs:10,retries:2,secret:"raw-secret"})
 `,
    ],
    {
      env: { ...process.env, AWS_LAMBDA_FUNCTION_NAME: "test-worker" },
      encoding: "utf8",
    },
  );
  const row = JSON.parse(log);
  assert.doesNotMatch(log, /raw-secret/);
  assert.equal(row.FunctionName, "test-worker");
  const [directive] = row._aws.CloudWatchMetrics;
  assert.equal(directive.Namespace, "ActorPort");
  assert.deepEqual(directive.Dimensions, [["FunctionName"]]);
  for (const { Name } of directive.Metrics)
    assert.equal(typeof row[Name], "number", Name);
  assert.deepEqual(
    [
      row.Commands,
      row.Commits,
      row.Retries,
      row.Failures,
      row.UnresolvedAttempts,
      row.IntegrityFailures,
    ],
    [1, 0, 2, 1, 1, 1],
  );
});
test("local CLI telemetry is opt-in and leaves stdout machine-readable", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "actorport-log-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const cli = resolve(process.env.ACTORPORT_BIN || "dist/cli.js");
  execFileSync(process.execPath, [cli, "init", join(cwd, "app")]);
  function call(enabled) {
    const result = require("node:child_process").spawnSync(
      process.execPath,
      [cli, "call", "private-actor", "private-command", '{"add":2}'],
      {
        cwd: join(cwd, "app"),
        encoding: "utf8",
        env: {
          ...process.env,
          NODE_NO_WARNINGS: "1",
          ACTORPORT_CALLER: "private-user",
          ACTORPORT_TELEMETRY: enabled,
        },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).state, 2);
    return result.stderr;
  }
  assert.equal(call(""), "");
  const log = call("stderr");
  assert.doesNotMatch(log, /private-|"add"/);
  assert.equal(JSON.parse(log).outcome, "duplicate");
});
