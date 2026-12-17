const { test } = require("node:test");
const assert = require("node:assert/strict");
const { pilot } = require("../examples/pilot/run.cjs");
const { provider } = require("../examples/pilot/provider.cjs");
test("support pilot reopens a session after dispatch and verifies the replay offline", async () => {
  assert.deepEqual(await pilot(), {
    model: "local/bayes",
    label: "negative",
    destination: "review",
    modelCalls: 1,
    toolCalls: 1,
    playbackCalls: 0,
    verifiedVersion: 4,
    crashStatus: 37,
    settlement: "reconciled",
  });
});
test("local provider responds to changed text", async () => {
  const p = provider(false);
  assert.deepEqual(
    await p.infer(p.effect("excellent service great delivery").input),
    { label: "positive" },
  );
  assert.deepEqual(await p.infer(p.effect("").input), { label: "unknown" });
});
