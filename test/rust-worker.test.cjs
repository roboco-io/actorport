const test = require("node:test");
const { execFileSync } = require("node:child_process");
const { resolve } = require("node:path");

test("Python and TypeScript check the same Rust counter worker", () => {
  const cwd = resolve(__dirname, "..");
  const build = execFileSync("cargo", [
    "build", "--offline", "--locked", "--manifest-path", "rust/Cargo.toml",
    "--features", "lambda", "--bin", "actorport-counter", "--message-format=json",
  ], { cwd, encoding: "utf8" });
  const { executable } = build.trim().split("\n").map(line => JSON.parse(line))
    .find(row => row.target?.name === "actorport-counter" && row.executable);
  const env = { ...process.env, ACTORPORT_ARTIFACT_HASH: "a".repeat(64) };
  execFileSync("python3", ["-B", "protocol/counter_check.py", executable], { cwd, env });
  execFileSync(process.execPath, ["protocol/counter_check.mts", executable], { cwd, env });
});
