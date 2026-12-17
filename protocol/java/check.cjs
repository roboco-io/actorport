const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const sample = readFileSync("protocol/counter-event.json", "utf8");

// Match the native worker's sorted output for these ASCII-key fixtures.
function sorted(_, value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((k) => [k, value[k]]),
  );
}

const lines = require("../counter-worker.json").map((v) => {
  if (v.replace && sample.split(v.replace[0]).length !== 2) throw Error(v.id);
  const request = v.replace ? sample.replace(...v.replace) : sample;
  const output = v.error
    ? ""
    : JSON.stringify(
        {
          binding: JSON.parse(request).binding,
          ...v.reply,
        },
        sorted,
      );
  const error = v.error ? 'Error: "' + v.error + '"\n' : "";
  return [request, output, error]
    .map((s) => Buffer.from(s).toString("base64"))
    .join(" ");
});
execFileSync("java", ["protocol/java/Check.java", process.argv[2]], {
  input: lines.join("\n"),
  env: { ...process.env, ACTORPORT_COUNTER_ENGINE: "rust" },
});
