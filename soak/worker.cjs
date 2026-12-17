const { CloudStore } = require("@actorport-trial/aws.js");
const { invoke, inspect, replay } = require("@actorport-trial/index.js");
const { setTimeout: wait } = require("node:timers/promises");
const assert = require("node:assert/strict");
const db = new CloudStore();
const def = {
  version: "soak-1",
  initial: 0,
  reduce: (state, input) => state + input,
};
const slots = 4322;
const total = 1000000;
const start = Number(process.env.START);
exports.handler = async (event, context) => {
  if (event.action === "fault" || event.action === "recover") {
    const entry = await invoke(db, def, "fault", "same-id", 1, "probe");
    if (event.action === "fault") throw Error("Test exit after commit");
    assert.equal(entry.state, 1);
    assert.equal((await db.list("fault", "v")).length, 1);
    return {
      state: entry.state,
      version: entry.version,
      attempts: (await db.list("fault", "a")).length,
    };
  }
  const at = Date.parse(event.tick);
  const slot = Math.floor((at - start) / 60000);
  if (
    !Number.isSafeInteger(slot) ||
    slot < 0 ||
    slot >= slots ||
    Date.now() > start + (slots + 2) * 60000 ||
    Math.abs(Date.now() - at) > 90000
  )
    throw Error("Outside schedule");
  const id = "batch" + slot;
  const begin = Date.now();
  if (!(await db.insert("_control", { ["b" + slot]: { begin, at } })))
    return "already claimed";
  const count =
    Math.floor(((slot + 1) * total) / slots) -
    Math.floor((slot * total) / slots);
  try {
    for (let i = 0; i < count; i++) {
      await wait(Math.max(0, begin + (i * 48000) / count - Date.now()));
      const e = await invoke(db, def, id, String(i), 1, "probe");
      assert.equal(e.version, i + 1);
      assert.equal(e.state, i + 1);
      if (i % 97 === 0)
        assert.deepEqual(await invoke(db, def, id, String(i), 1, "probe"), e);
    }
    const rows = await db.list(id, "v");
    assert.equal(replay(def, rows), count);
    assert.equal(rows.length, count);
    for (const [n, r] of rows.entries()) assert.equal(r.id, String(n));
    const { hash } = inspect(rows);
    const report = {
      slot,
      count,
      begin,
      at,
      finish: Date.now(),
      hash,
      retries: Math.ceil(count / 97),
    };
    assert(await db.insert("_control", { ["r" + slot]: report }));
    console.log(JSON.stringify(report));
    return report;
  } catch (e) {
    await db.insert("_control", {
      ["e" + slot]: { slot, error: e.name, at: Date.now() },
    });
    throw e;
  }
};
