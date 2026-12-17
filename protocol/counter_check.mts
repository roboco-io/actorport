import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

type Vector = { id: string; replace?: [string, string] } &
  ({ error: string } | { reply: object });

const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
const sample = read("counter-event.json");
const vectors: Vector[] = JSON.parse(read("counter-worker.json"));
for (const vector of vectors) {
  let input = sample;
  if (vector.replace) {
    const [before, after] = vector.replace;
    assert.equal(sample.split(before).length, 2, vector.id);
    input = sample.replace(before, after);
  }
  const child = spawnSync(process.argv[2], ["--local"], {
    input, encoding: "utf8", timeout: 5000,
  });
  if (child.error) throw child.error;
  if ("error" in vector) {
    assert.equal(child.status, 1, vector.id);
    assert.equal(child.stdout, "", vector.id);
    assert.equal(child.stderr.trim(), `Error: "${vector.error}"`, vector.id);
  } else {
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(JSON.parse(child.stdout), {
      binding: JSON.parse(input).binding, ...vector.reply,
    }, vector.id);
  }
}
