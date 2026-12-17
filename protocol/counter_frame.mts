import { readSync } from "node:fs";
import type { reduceCounter } from "./counter_reducer.mts";

function readExactly(size: number) {
  const buffer = Buffer.alloc(size);
  for (let offset = 0; offset < size;) {
    const count = readSync(0, buffer, offset, size - offset, null);
    if (!count) throw new Error("truncated");
    offset += count;
  }
  return buffer;
}

export function run(reduce: typeof reduceCounter) {
  const size = readExactly(4).readUInt32BE();
  if (!size || size > 5_000_000) throw new Error("size");
  const event = JSON.parse(readExactly(size).toString("utf8"));
  if (readSync(0, Buffer.alloc(1), 0, 1, null)) throw new Error("trailing");
  const response = Buffer.from(JSON.stringify(reduce(event)));
  if (response.length > 5_000_000) throw new Error("size");
  const header = Buffer.alloc(4);
  header.writeUInt32BE(response.length);
  process.stdout.write(Buffer.concat([header, response]));
}
