import type { Actor } from "@roboco/actorport";
const sender: Actor<number, { amount: number; dueAt: number }> = {
  version: "sender-1",
  initial: 0,
  reduce: (n, { amount }) => {
    if (!Number.isSafeInteger(amount)) throw Error("Invalid amount");
    return n + 1;
  },
  messages: (_, c) => [{ to: "totals", command: c.amount, dueAt: c.dueAt }],
};
export default sender;
