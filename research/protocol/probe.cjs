// Observe the unmodified ActorPort runtime. Sign the JSON that a reviewer receives.
const { generateKeyPairSync } = require("node:crypto");
const {
  canonical,
  digest,
  invoke,
  history,
  checkpoint,
  verifyHistory,
} = require("../../dist");
const { LocalStore } = require("../../dist/local");
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const actor = {
  version: "echo-1",
  initial: null,
  reduce: (_, command) => command,
};
async function measure(raw) {
  const db = new LocalStore(":memory:");
  try {
    const input = JSON.parse(raw);
    const encoded = canonical(input);
    await invoke(db, actor, "example", "cmd", input, "test");
    const entries = await history(db, "example");
    const proof = checkpoint(entries, privateKey);
    verifyHistory(entries, proof, publicKey);
    return { encoded, hash: digest(input), entries, proof };
  } catch (error) {
    return { error: error.name };
  } finally {
    db.close();
  }
}
async function main() {
  const cases = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  const results = [];
  for (const raw of cases) results.push(await measure(raw));
  process.stdout.write(
    JSON.stringify({
      key: publicKey.export({ type: "spki", format: "pem" }),
      results,
    }),
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
