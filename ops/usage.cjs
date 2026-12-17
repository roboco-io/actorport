// Use rates effective for a single workload, region and accounting period.
const { readFileSync } = require("node:fs");
const assert = require("node:assert/strict");
function estimate({ commits, usage, rates }) {
  assert(Number.isSafeInteger(commits) && commits >= 0, "Invalid commit count");
  const breakdown = {};
  for (const key of [
    "workerGBSeconds",
    "workerInvocations",
    "readUnits",
    "writeUnits",
    "signedCheckpoints",
    "logGiB",
    "storageGiBMonths",
  ]) {
    const units = usage[key],
      rate = rates[key];
    assert(
      [units, rate, units * rate].every((x) => Number.isFinite(x) && x >= 0),
      "Invalid usage or rate for " + key,
    );
    breakdown[key] = units * rate;
  }
  const total = Object.values(breakdown).reduce((a, b) => a + b, 0);
  assert(Number.isFinite(total));
  return {
    commits,
    breakdown,
    total,
    perCommit: commits ? total / commits : null,
  };
}
module.exports = { estimate };
if (require.main === module)
  console.log(
    JSON.stringify(
      estimate(JSON.parse(readFileSync(process.argv[2], "utf8"))),
      null,
      2,
    ),
  );
