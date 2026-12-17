// Run from a built checkout. All workload files are private to this rehearsal.
const {
  AgentSession,
  PendingEffectError,
  playback,
} = require("@roboco/actorport/agents");
const { LocalStore } = require("@roboco/actorport/local");
const {
  history,
  checkpoint,
  verifyHistory,
  digest,
} = require("@roboco/actorport");
const { provider } = require("./provider.cjs");
const { spawnSync, execFileSync } = require("node:child_process");
const { generateKeyPairSync } = require("node:crypto");
const { join } = require("node:path");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const name = "support-14";
const text = "My order arrived damaged and the service was awful.";
const load = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
async function run(dir, flan, crash) {
  const db = new LocalStore(join(dir, "session.sqlite"));
  const session = new AgentSession(db, name, "pilot");
  const model = provider(flan);
  const count = (event) => fs.appendFileSync(join(dir, "calls"), event + "\n");
  try {
    const { label } = await session.run(
      1,
      model.effect(text),
      async (input) => {
        count("model");
        try {
          return await model.infer(input);
        } catch (e) {
          console.error(e.message);
          throw e;
        }
      },
    );
    const tool = {
      kind: "tool",
      name: "queue-review",
      input: { ticket: name, label },
    };
    const receiptPath = join(dir, "queue.json");
    const dispatch = () => {
      return session.run(2, tool, async (input, claim) => {
        count("tool");
        const result = {
          destination: input.label === "positive" ? "feedback" : "review",
          ticket: input.ticket,
        };
        // This file models a separate queue that supports lookup by provider claim.
        fs.writeFileSync(
          receiptPath,
          JSON.stringify({ claim, request: digest(input), result }),
          { flag: "wx", flush: true },
        );
        if (crash) process.exit(37);
        return result;
      });
    };
    if (crash) {
      await dispatch();
      throw Error("Expected crash");
    }
    const receipt = load(receiptPath);
    await assert.rejects(
      dispatch(),
      (e) => e instanceof PendingEffectError && e.claim === receipt.claim,
    );
    assert.equal(receipt.request, digest(tool.input));
    await session.settle(2, tool, receipt.claim, receipt.result);
    assert.deepEqual(await dispatch(), receipt.result);
    return history(db, name);
  } finally {
    db.close();
  }
}
async function pilot(flan = false) {
  const dir = fs.mkdtempSync(
    join(require("node:os").tmpdir(), "actorport-pilot-"),
  );
  try {
    const child = spawnSync(
      process.execPath,
      [__filename, ...(flan ? ["--flan"] : [])],
      {
        env: { ...process.env, AP_PILOT_CHILD_DIR: dir },
        encoding: "utf8",
        timeout: 150000,
      },
    );
    assert.equal(child.status, 37, child.stderr);
    const entries = await run(dir, flan, false);
    const calls = () => fs.readFileSync(join(dir, "calls"), "utf8");
    assert.equal(calls(), "model\ntool\n");
    const before = calls().trim().split("\n");
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const proof = checkpoint(entries, privateKey);
    fs.writeFileSync(
      join(dir, "evidence.json"),
      JSON.stringify({ entries, proof }),
    );
    fs.renameSync(join(dir, "session.sqlite"), join(dir, "closed.sqlite"));
    const independent = JSON.parse(
      execFileSync(
        process.execPath,
        [
          "-e",
          `
      const fs=require("node:fs")
      const {entries,proof}=JSON.parse(fs.readFileSync("evidence.json","utf8"))
      const key=fs.readFileSync(0,"utf8")
      const {verifyHistory}=require(process.argv[1])
      console.log(JSON.stringify(verifyHistory(entries,proof,key)))
    `,
          require.resolve("@roboco/actorport"),
        ],
        {
          cwd: dir,
          input: publicKey.export({ type: "spki", format: "pem" }),
          encoding: "utf8",
        },
      ),
    );
    const saved = load(join(dir, "evidence.json"));
    const head = verifyHistory(saved.entries, saved.proof, publicKey);
    const turns = playback(saved.entries);
    assert.deepEqual(head, independent);
    assert.equal(head.actor, name);
    assert.equal(turns[1].completion.origin, "reconciled");
    assert.deepEqual(turns[0].completion.result, { label: "negative" });
    assert.throws(() =>
      verifyHistory(saved.entries.slice(0, -1), saved.proof, publicKey),
    );
    assert.equal(calls(), "model\ntool\n");
    return {
      model: turns[0].effect.name,
      label: turns[0].completion.result.label,
      destination: turns[1].completion.result.destination,
      modelCalls: before.filter((x) => x === "model").length,
      toolCalls: before.filter((x) => x === "tool").length,
      playbackCalls: calls().trim().split("\n").length - before.length,
      verifiedVersion: head.version,
      crashStatus: child.status,
      settlement: turns[1].completion.origin,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
if (require.main === module) {
  const flan = process.argv.includes("--flan");
  const child = process.env.AP_PILOT_CHILD_DIR;
  const task = child ? run(child, flan, true) : pilot(flan);
  task
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
module.exports = { pilot };
