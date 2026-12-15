import type { Actor } from "@roboco-io/actorport";

const counter: Actor<number, { add: number; scratchMiB?: number }> = {
  version: "counter-1",
  initial: 0,
  reduce(state, command) {
    const { add, scratchMiB = 0 } = command;
    if (!Number.isSafeInteger(add) || !Number.isSafeInteger(state + add))
      throw Error("Expected a safe integer increment and result");
    if (![0, 64, 256].includes(scratchMiB)) throw Error("Invalid buffer size");
    if (scratchMiB) {
      const buffer = Buffer.alloc(scratchMiB * 1024 * 1024, 7);
      if (buffer[buffer.length - 1] !== 7) throw Error("Memory check failed");
    }
    return state + add;
  },
};
export default counter;
