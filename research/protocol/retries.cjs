// Exercise command identity through the development SDK and a real SQLite store.
const { LocalStore } = require("../../dist/local");
const { invoke, attempts, history } = require("../../dist");
const actor = { version: "id-1", initial: null, reduce: (_, c) => c };
async function retry(first, second) {
  const store = new LocalStore(":memory:");
  try {
    const submit = (value) =>
      invoke(store, actor, "test", "cmd", JSON.parse(value), "demo");
    await submit(first);
    let outcome;
    try {
      await submit(second);
      outcome = "duplicate";
    } catch (e) {
      if (e.message !== "Command ID conflict") throw e;
      outcome = "conflict";
    }
    const records = await attempts(store, "test");
    if (!records.some((x) => x.outcome === outcome))
      throw Error("Missing outcome");
    return {
      first,
      second,
      outcome,
      versions: (await history(store, "test")).length,
    };
  } finally {
    store.close();
  }
}
async function main() {
  const inputs = [
    ["9007199254740992", "9007199254740993"],
    ['"9007199254740992"', '"9007199254740993"'],
    ['{"a":1,"a":2}', '{"a":2}'],
    ['{"b":1,"a":2}', '{"a":2,"b":1}'],
    ['{"id":null}', "{}"],
    ['"é"', '"e\\u0301"'],
    ["1e20", "100000000000000000000"],
    ["1e-400", "0"],
  ];
  console.log(
    JSON.stringify(
      await Promise.all(inputs.map(([a, b]) => retry(a, b))),
      null,
      2,
    ),
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
