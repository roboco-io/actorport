# Delivery and timers

This development SDK extension adds a sender-local outbox. A trusted application drives delivery. Automatic polling is opt-in. The public handler does not expose delivery or cancellation.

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
- Only a trusted host should drive the outbox. The CLI and service reject command IDs starting with `delivery:`. Reserve this namespace in any application that calls the lower-level invoke API directly. Before upgrading, check existing IDs for collisions. Require an allowlist for the sender, recipient and message schema. Never let untrusted input choose a reducer or invoke cancel directly. A sender qualified as tenant:red/inventory resolves reserved to tenant:red/reserved. Qualified destinations in messages are rejected.
- Use the same store for both actors. A DynamoDB driver needs GetItem, Query, PutItem and DeleteItem. Keep deletion privileges off the application worker. A direct trusted SDK driver needs these permissions. The CDK schedule separates acknowledgements from routing code. Retain decision records and receipts during recovery. Include pending pointers in backups. Historical signatures cover intent, not current queue completeness or delivery status.

Run `npm run build && node --test test/delivery.test.cjs` to exercise the local transaction, rollback, retry, cancellation, concurrent expiry, tenant boundaries and pressure limits. DynamoDB behavior requires a separate deployment test.

## Automatic polling

The opt-in scheduler runs a trusted resolver against known senders. The local poller waits for a batch to finish before scheduling the next one. Await its stop function before closing the store.

```ts
import { startPoller } from "@roboco/actorport/schedule";
const stop = startPoller(db, ["demo"], resolve, {
  intervalMs: 1000,
  limit: 8,
  onResult: ({ delivered, failed }) => console.log({ delivered, failed }),
});
// After the host stops accepting work
await stop();
```

For AWS use the separate CDK construct with a trusted route module. An example sender and route are in examples/delivery. The scheduled dispatcher has no DeleteItem grant. A separate acknowledger checks the sender allowlist, pointer, decision and recipient receipt before deleting an outbox key. Its IAM delete grant is limited to the configured sender partitions. The public handler cannot choose the clock, sender list or resolver.

```ts
import { DeliverySchedule } from "@roboco/actorport/schedule";
const driver = new DeliverySchedule(stack, "Timers", {
  table: runtime.table,
  routes: "examples/delivery/routes.ts",
  senders: ["demo"],
  minutes: 1,
  limit: 8,
});
```

The schedule polls between one and sixteen distinct sender IDs. Configure fully qualified IDs for tenant-scoped actors. The route module must export a default resolver and explicitly allow each sender and destination pair. Unknown senders are never scanned. Give each sender to a single scheduler. Repeated invocations may overlap, so recipients still need stable receipts. A denied route remains pending, healthy senders proceed and a worker error triggers the alarm. The delivered count excludes work from failed batches. Use receipts for authoritative accounting.

The polling interval is not a delivery deadline. EventBridge Scheduler and Lambda can introduce additional delay. Each tick may incur charges even with no pending messages. Pass an end date for a trial. Remove the stack when the trial ends.

## Incident recovery

Pass an alarmTopic to route error and missing-invocation alarms to SNS. After three missing periods check the schedule and role. Disable alerts intentionally when a time-limited schedule expires. A denied destination stalls that sender in order. Inspect the pending pointer against the committed message plan, restore the authorized route, and rerun the poller. Never remove the first pointer just to unblock the queue. The regression test exercises one rejected route followed by a valid command and checks that repairing the route delivers both exactly once in that fixture.

The acknowledgement function bundles no application reducer. The dispatcher still executes trusted code with table read and conditional write access. IAM LeadingKeys protects partitions, not individual sort keys. Do not run untrusted code with either role.
