const { spawnSync } = require("node:child_process");
const cases = require("../worker_vectors.cjs").map(
  ({ id, request, output, error }) => {
    const result = spawnSync(process.argv[2], ["--local"], {
      env: { ...process.env, ACTORPORT_COUNTER_ENGINE: "rust" },
      input: request,
      encoding: "utf8",
      timeout: 5000,
    });
    if (result.error) throw result.error;
    return {
      id,
      expected: { status: error ? 1 : 0, output, error },
      actual: {
        status: result.status,
        output: result.stdout,
        error: result.stderr,
      },
    };
  },
);
function verify(observations) {
  return spawnSync(
    process.execPath,
    ["protocol/wasm/run.cjs", process.argv[3]],
    {
      input: JSON.stringify(observations),
      timeout: 5000,
      encoding: "utf8",
    },
  );
}

const result = verify(cases);
if (result.status !== 0) throw result.error ?? Error(result.stderr);
const first = cases[0];
const changed = verify([
  { ...first, actual: { ...first.actual, output: first.actual.output + "!" } },
]);
if (changed.status !== 1 || !changed.stderr.includes("mismatch: " + first.id)) {
  throw Error("WASI driver failed its negative control");
}
