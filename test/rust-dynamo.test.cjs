const { test } = require("node:test");
const { execFileSync } = require("node:child_process");
const { resolve } = require("node:path");

test("the isolated DynamoDB trial checks fencing and replay without AWS", () => {
  const opts = {
    cwd: resolve(__dirname, "../rust/aws"),
    env: {
      ...process.env,
      CARGO_TARGET_DIR: resolve(__dirname, "../rust/target/aws"),
    },
    timeout: 480000,
  };
  for (const args of [
    ["fmt", "--", "--check"],
    ["test", "--locked"],
    ["clippy", "--all-targets", "--locked", "--", "-D", "warnings"],
  ])
    execFileSync("cargo", args, opts);
  execFileSync("bash", ["-n", "../../protocol/rollout/build.sh"], opts);
  for (const script of ["reference", "stack"])
    execFileSync(
      process.execPath,
      ["--check", "../../protocol/rollout/" + script + ".cjs"],
      opts,
    );
  execFileSync(
    "python3",
    [
      "-c",
      'import ast,pathlib; ast.parse(pathlib.Path("../../protocol/rollout/trial.py").read_text())',
    ],
    opts,
  );
});
