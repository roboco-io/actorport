# Delivery and timers

This development SDK extension adds a sender-local outbox. A trusted application drives delivery. The package does not provision a scheduler or expose delivery and cancellation through the public handler.

## Example

Use a dedicated database or table for the application. This example assumes trusted callers and an explicit allowlist. Supply a future deadline in the input so replay can reproduce it.

```ts
import { invoke, type Actor } from "@roboco/actorport";
import { LocalStore } from "@roboco/actorport/local";
import { drain, cancel } from "@roboco/actorport/delivery";

const db = new LocalStore("example.sqlite");
const stock: Actor<number, { units: number; deadline: number }> = {
  version: "stock-1",
  initial: 10,
  reduce: (available, order) => available - order.units,
  messages: (_, order) => [
    { to: "reserved", command: order.units },
    { to: "reminders", command: 1, dueAt: order.deadline },
  ],
};
const counter: Actor<number, number> = {
  version: "counter-1",
  initial: 0,
  reduce: (value, amount) => value + amount,
};

try {
  const receipt = await invoke(db, stock, "inventory", "order-7",
    { units: 3, deadline: 2000000000000 }, "operator");
  await drain(db, "inventory", (to, from) =>
    from === "inventory" && ["reserved", "reminders"].includes(to)
      ? counter : undefined);
  await cancel(db, "inventory", receipt.version, 1);
} finally {
  db.close();
}
```

## Contract

- The optional synchronous messages function receives copies of the next state and command. Return JSON messages with a destination, command and optional positive UTC epoch deadline in milliseconds. Replay recomputes and compares the plan without sending. The version hash covers the plan. Older entries without a plan stay readable.
- The same transaction commits the version, receipt, attempt and one pending pointer per outbound command. Reference keys sort by due time, version and zero-based array index. Immediate messages sort first and follow sender commit order. Simultaneous senders have no global order. Continuous immediate traffic can delay timers.
- Batches read at most 16 pointers by default. Pass `{ limit: 1 }` through `{ limit: 64 }` as the fourth argument. The default clock is sampled at batch start. Only a trusted driver may override `now`. Poll every known sender even when no requests arrive. Repeatedly drain until caught up and schedule another poll for future deadlines. An empty result can mean a future deadline or a cancellation. Inspect `db.pending(sender, 1)` to see whether pointers remain.
- A sender can enqueue up to 16 messages per transition and hold 64 outstanding pointers, including timers. The combined canonical command, state and plan must fit below 300,000 bytes. On saturation the sender rejects the transition as contention. Drain or cancel work before retrying the original ID. Avoid cycles that require a full outbox to schedule more work before a recipient can commit.
- A persistent first-writer decision arbitrates cancellation versus dispatch. Cancellation of a timer returns true if cancelled, including repeated calls. It returns false once delivery has been claimed, even when the recipient still needs a retry. An unavailable recipient stops the batch. Alert operators on repeated failures and fix the route or reducer before retrying.
- Each delivery ID binds sender, version and slot. A crash after recipient commit leaves a pending pointer. Retrying reuses the receipt. Concurrent drainers can both report the same successful ID. Only the recipient transition is deduplicated. Reducers may run repeatedly. Keep external effects outside them.
- Only a trusted host should drive the outbox. Reserve the delivery: ID prefix for the driver. Require an allowlist for the sender, recipient and message schema. Never let untrusted input choose a reducer or invoke cancel directly. A sender qualified as tenant:red/inventory resolves reserved to tenant:red/reserved. Qualified destinations in messages are rejected.
- Use the same store for both actors. A DynamoDB driver needs GetItem, Query, PutItem and DeleteItem. Keep deletion privileges off the application worker. The driver removes pending keys only after cancellation or a confirmed result. Retain decision records and receipts during recovery. Include pending pointers in backups. Historical signatures cover intent, not current queue completeness or delivery status.

Run `npm run build && node --test test/delivery.test.cjs` to exercise the local transaction, rollback, retry, cancellation, concurrent expiry, tenant boundaries and pressure limits. DynamoDB behavior requires a separate deployment test.
