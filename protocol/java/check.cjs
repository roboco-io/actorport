const { execFileSync } = require("node:child_process");
const lines = require("../worker_vectors.cjs").map(
  ({ request, output, error }) => {
    return [request, output, error]
      .map((s) => Buffer.from(s).toString("base64"))
      .join(" ");
  },
);
execFileSync("java", ["protocol/java/Check.java", process.argv[2]], {
  input: lines.join("\n"),
  env: { ...process.env, ACTORPORT_COUNTER_ENGINE: "rust" },
});
