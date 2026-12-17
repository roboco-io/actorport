import {
  type Store,
  type Actor,
  destination,
  messageKey,
  invoke,
  validateId,
  digest,
  MAX_PENDING,
  type Entry,
} from "./index";

export type Resolver = (
  recipient: string,
  sender: string,
) => Actor<any, any> | undefined;

async function source(
  db: Store,
  sender: string,
  version: number,
  index: number,
) {
  validateId(sender);
  if (
    !Number.isSafeInteger(version) ||
    version < 1 ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= 16
  )
    throw Error("Invalid message position");
  const entry: Entry = await db.get(
    sender,
    "v" + String(version).padStart(16, "0"),
  );
  if (
    !entry ||
    entry.version !== version ||
    entry.actor !== sender ||
    !entry.messages?.[index]
  )
    throw Error("Unknown message");
  const { hash, ...data } = entry;
  if (digest(data) !== hash) throw Error("Outbox integrity failure");
  const message = entry.messages[index];
  const key = messageKey(version, index, message);
  const id = "delivery:" + digest([sender, version, index]);
  return { message, key, id, decision: "x" + key };
}

// One insert-only decision arbitrates cancellation versus expiry, including across restarts.
async function decide(
  db: Store,
  sender: string,
  decision: string,
  choice: "deliver" | "cancel",
) {
  if (await db.insert(sender, { [decision]: choice })) return choice;
  const existing = await db.get(sender, decision);
  if (existing !== "cancel" && existing !== "deliver")
    throw Error("Delivery decision unavailable. Retry later");
  return existing;
}
export async function cancel(
  db: Store,
  sender: string,
  version: number,
  index: number,
) {
  const { key, message, decision } = await source(db, sender, version, index);
  if (!message.dueAt || !db.dismiss)
    throw Error("Expected a timer on a delivery store");
  if ((await decide(db, sender, decision, "cancel")) !== "cancel") return false;
  await db.dismiss(sender, key);
  return true;
}
export async function drain(
  db: Store,
  sender: string,
  resolve: Resolver,
  { limit = 16, now = Date.now() } = {},
) {
  validateId(sender);
  if (!db.pending || !db.dismiss)
    throw Error("Store does not support delivery");
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > MAX_PENDING ||
    !Number.isSafeInteger(now) ||
    now < 0
  )
    throw Error("Invalid drain bounds");
  const delivered: string[] = [];
  for (const k of await db.pending(sender, limit)) {
    const match = /^o([0-9]{16}):v([0-9]{16}):([0-9]{2})$/.exec(k);
    if (!match) throw Error("Malformed outbox key");
    if (Number(match[1]) > now) break;
    const { message, key, id, decision } = await source(
      db,
      sender,
      Number(match[2]),
      Number(match[3]),
    );
    if (key !== k) throw Error("Outbox key mismatch");
    const to = destination(sender, message.to);
    const actor = resolve(to, sender);
    if (!actor) throw Error("Destination denied");
    if ((await decide(db, sender, decision, "deliver")) === "deliver") {
      await invoke(
        db,
        actor,
        to,
        id,
        message.command,
        "sender:" + digest(sender),
      );
      delivered.push(id);
    }
    await db.dismiss(sender, key);
  }
  return delivered;
}

// Runs in the separate, trusted cleanup function. Never accept a record key alone.
export async function acknowledge(
  db: Store,
  senders: readonly string[],
  sender: string,
  k: string,
) {
  const match =
    typeof k === "string" && /^o([0-9]{16}):v([0-9]{16}):([0-9]{2})$/.exec(k);
  if (!match || !senders.includes(sender) || !db.dismiss)
    throw Error("Invalid acknowledgement");
  const { id, key, message, decision } = await source(
    db,
    sender,
    Number(match[2]),
    Number(match[3]),
  );
  if (k !== key) throw Error("Unexpected pointer");
  const outcome = await db.get(sender, decision);
  if (outcome === "deliver") {
    const actor = destination(sender, message.to);
    const receipt = await db.get(actor, "c" + id);
    const caller = "sender:" + digest(sender);
    if (
      !receipt ||
      !Number.isSafeInteger(receipt.version) ||
      receipt.version < 1 ||
      receipt.requestHash !==
        digest({ actor, id, command: message.command, caller })
    )
      throw Error("Missing delivery receipt");
    const entry = await db.get(
      actor,
      "v" + String(receipt.version).padStart(16, "0"),
    );
    if (!entry) throw Error("Missing destination version");
    const { hash, ...fields } = entry;
    if (
      hash !== receipt.hash ||
      hash !== digest(fields) ||
      fields.actor !== actor ||
      fields.version !== receipt.version ||
      fields.id !== id ||
      fields.caller !== caller ||
      digest(fields.command) !== digest(message.command)
    )
      throw Error("Invalid delivery evidence");
  } else if (outcome !== "cancel" || !message.dueAt)
    throw Error("Missing delivery decision");
  await db.dismiss(sender, k);
}
