import { CommandTrace, type Observer, type CommandEvent } from "./telemetry";
export type { CommandEvent, Observer } from "./telemetry";
import { createHash, randomUUID, sign, verify } from "node:crypto";

export type Message = { to: string; command: unknown; dueAt?: number };
export const MAX_PENDING = 64;
export interface Actor<S, C> {
  version: string;
  initial: S;
  reduce(state: S, command: C): S;
  messages?(stateAfter: S, command: C): readonly Message[];
}
export function defineActor<S, C>(actor: Actor<S, C>) {
  return actor;
}
export type Entry = {
  actor: string;
  version: number;
  id: string;
  attempt: string;
  caller: string;
  time: string;
  command: unknown;
  code: string;
  state: unknown;
  previous: string;
  messages?: readonly Message[];
  hash: string;
};
export interface Store {
  // Required for checkEmpty. Include keys outside the current record format.
  pending?(actor: string, limit: number): Promise<string[]>;
  dismiss?(actor: string, key: string): Promise<void>;
  hasRecords?(actor: string): Promise<boolean>;
  get(actor: string, key: string): Promise<any>;
  list(
    actor: string,
    prefix: string,
    last?: boolean,
    checkRow?: (key: string, row: any) => void,
  ): Promise<any[]>;
  insert(actor: string, items: Record<string, unknown>): Promise<boolean>;
}
export function canonical(x: any): string {
  if (
    x === null ||
    typeof x === "string" ||
    typeof x === "boolean" ||
    (typeof x === "number" && Number.isFinite(x))
  )
    return JSON.stringify(x);
  if (Array.isArray(x)) return "[" + Array.from(x, canonical).join(",") + "]";
  if (typeof x === "object" && Object.getPrototypeOf(x) === Object.prototype)
    return (
      "{" +
      Object.keys(x)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + canonical(x[k]))
        .join(",") +
      "}"
    );
  throw Error("Only finite JSON data is supported");
}
export function digest(x: unknown) {
  return createHash("sha256").update(canonical(x)).digest("hex");
}
function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
class IntegrityError extends Error {}
function integrity(value: unknown, message: string): asserts value {
  if (!value) throw new IntegrityError(message);
}
const key = (v: number) => "v" + String(v).padStart(16, "0");
function checkVersionKey(storedKey: string, entry: Entry) {
  integrity(
    Number.isSafeInteger(entry?.version) && storedKey === key(entry.version),
    "History key mismatch",
  );
}

export async function history(db: Store, actor: string): Promise<Entry[]> {
  validateId(actor);
  const entries = await db.list(actor, "v", false, checkVersionKey);
  check(
    entries.every((entry) => entry?.actor === actor),
    "History actor mismatch",
  );
  if (entries.length) inspect(entries);
  return entries;
}

function isId(x: unknown) {
  return typeof x === "string" && /^[a-zA-Z0-9_.:@/-]{1,200}$/.test(x);
}
export function validateId(x: string) {
  check(isId(x), "Invalid identifier");
  return x;
}

function hasEntryFields(data: Omit<Entry, "hash">) {
  return (
    isId(data.code) &&
    isId(data.id) &&
    isId(data.caller) &&
    isId(data.attempt) &&
    isAttemptTime(data.time) &&
    Object.hasOwn(data, "command") &&
    Object.hasOwn(data, "state")
  );
}

function entryRequestHash({ actor, id, command, caller }: Entry) {
  return digest({ actor, id, command, caller });
}

function matchesReceipt(receipt: any, entry: Entry) {
  return (
    receipt?.version === entry.version &&
    receipt.hash === entry.hash &&
    receipt.requestHash === entryRequestHash(entry)
  );
}

// Pause writes across both scans. Compare the result with the verified source.
export async function checkReceipts(db: Store, actor: string) {
  const entries = await history(db, actor);
  const head = entries.at(-1);
  check(head, "Empty history");
  const pending = new Map(entries.map((entry) => ["c" + entry.id, entry]));
  const rows = await db.list(actor, "c", false, (key, receipt) => {
    const entry = pending.get(key);
    check(entry && matchesReceipt(receipt, entry), "Receipt mismatch");
    pending.delete(key);
  });
  check(!pending.size && rows.length === entries.length, "Receipt mismatch");
  return { actor, version: head.version, hash: head.hash };
}

function checkStored(entry: Entry, actor: string) {
  const { hash, ...data } = entry;
  integrity(
    data.actor === actor &&
      Number.isSafeInteger(data.version) &&
      data.version > 0 &&
      (data.version === 1 ? data.previous === "" : isSha256(data.previous)) &&
      hasEntryFields(data) &&
      digest(data) === hash,
    "Stored entry integrity failure",
  );
}

async function checkStoredLink(db: Store, entry: Entry, actor: string) {
  checkStored(entry, actor);
  if (entry.version === 1) return;
  const previous = await db.get(actor, key(entry.version - 1));
  integrity(
    previous?.version === entry.version - 1 && previous.hash === entry.previous,
    "Stored entry integrity failure",
  );
  checkStored(previous, actor);
}

// Pause writes during cutover. The probe does not reserve the actor.
export async function checkEmpty(db: Store, actor: string) {
  validateId(actor);
  check(db.hasRecords, "Store cannot check the actor partition");
  check((await db.hasRecords(actor)) === false, "Actor already has records");
  return { actor, empty: true };
}

const terminalOutcomes = [
  "committed",
  "duplicate",
  "conflict",
  "contention",
  "rejected",
];

function isAttemptTime(value: unknown) {
  return typeof value === "string" && new Date(value).toJSON() === value;
}

function hasOnlyAttemptFields(row: object, includeOutcome: boolean) {
  return Object.keys(row).every(
    (field) =>
      ["attempt", "id", "caller", "time", "requestHash"].includes(field) ||
      (includeOutcome && (field === "outcome" || field === "version")),
  );
}

// Attempts permission does not grant access to commands or state.
function checkAttemptRow(row: any, terminal: boolean) {
  check(
    row &&
      typeof row === "object" &&
      !Array.isArray(row) &&
      isId(row.attempt) &&
      isId(row.id) &&
      isId(row.caller) &&
      isAttemptTime(row.time) &&
      isSha256(row.requestHash) &&
      (!terminal || terminalOutcomes.includes(row.outcome)) &&
      (row.outcome === "committed"
        ? Number.isSafeInteger(row.version) && row.version > 0
        : !Object.hasOwn(row, "version")) &&
      hasOnlyAttemptFields(row, terminal),
    "Attempt integrity failure",
  );
}

export async function attempts(db: Store, actor: string) {
  validateId(actor);
  const read = (prefix: string) =>
    db.list(actor, prefix, false, (key, row) => {
      check(
        isId(row?.attempt) && key === prefix + row.attempt,
        "Attempt integrity failure",
      );
    });
  const received = await read("i");
  const outcomes = await read("a");
  for (const outcome of outcomes) checkAttemptRow(outcome, true);
  const byAttempt = new Map(outcomes.map((a) => [a.attempt, a]));
  check(byAttempt.size === outcomes.length, "Attempt integrity failure");
  const seenIntakes = new Set<string>();
  for (const event of received) {
    checkAttemptRow(event, false);
    check(!seenIntakes.has(event.attempt), "Attempt integrity failure");
    seenIntakes.add(event.attempt);
    const terminal = byAttempt.get(event.attempt);
    if (!terminal)
      byAttempt.set(event.attempt, { ...event, outcome: "unresolved" });
    else if (
      ["requestHash", "caller", "id", "time"].some(
        (k) => terminal[k] !== event[k],
      )
    )
      throw Error("Attempt integrity failure");
  }
  return [...byAttempt.values()].sort(
    (a, b) =>
      a.time.localeCompare(b.time) || a.attempt.localeCompare(b.attempt),
  );
}

export function destination(sender: string, to: string) {
  validateId(sender);
  validateId(to);
  check(!to.startsWith("tenant:"), "Use an unqualified destination");
  if (!sender.startsWith("tenant:")) return to;
  const match = sender.match(/^tenant:[A-Za-z0-9_-]{1,64}\//);
  check(match, "Invalid tenant sender");
  return validateId(match[0] + to);
}

export function messageKey(version: number, index: number, message: Message) {
  return (
    "o" +
    String(message.dueAt ?? 0).padStart(16, "0") +
    ":" +
    key(version) +
    ":" +
    String(index).padStart(2, "0")
  );
}

function plan<S, C>(def: Actor<S, C>, actor: string, state: S, command: C) {
  if (!def.messages) return [];
  const messages = def.messages(
    structuredClone(state),
    structuredClone(command),
  );
  check(
    Array.isArray(messages) && messages.length <= 16,
    "At most 16 outbound messages per command",
  );
  canonical(messages);
  for (const item of messages) {
    check(
      item && typeof item === "object" && Object.hasOwn(item, "command"),
      "Invalid message",
    );
    destination(actor, item.to);
    if (Object.hasOwn(item, "dueAt"))
      check(
        Number.isSafeInteger(item.dueAt) && item.dueAt > 0,
        "Invalid timer deadline",
      );
  }
  return structuredClone(messages) as readonly Message[];
}

export async function invoke<S, C>(
  db: Store,
  def: Actor<S, C>,
  actor: string,
  id: string,
  command: C,
  caller: string,
  observer?: Observer,
): Promise<Entry> {
  validateId(actor);
  validateId(id);
  validateId(caller);
  validateId(def.version);
  const attempt = randomUUID(),
    time = new Date().toISOString();
  const trace = observer ? new CommandTrace() : undefined;
  try {
    // Validate before cloning so a class instance cannot become plain JSON.
    if (command !== null && typeof command === "object") {
      canonical(command);
      command = structuredClone(command);
    }
    const request = { actor, id, command, caller };
    const meta = { id, attempt, time, caller, requestHash: digest(request) };
    check(
      await db.insert(actor, { ["i" + attempt]: meta }),
      "Attempt collision",
    );
    if (trace) trace.unresolved = true;
    const log = async (
      outcome: Exclude<CommandEvent["outcome"], "error" | "committed">,
    ) => {
      check(
        await db.insert(actor, { ["a" + attempt]: { ...meta, outcome } }),
        "Attempt outcome collision",
      );
      if (trace) {
        trace.unresolved = false;
        trace.outcome = outcome;
      }
    };
    for (let i = 0; i < 16; i++) {
      if (trace) {
        trace.retries = i;
        trace.phase("readMs");
      }
      const found = await db.get(actor, "c" + id);
      if (found) {
        if (found.requestHash !== meta.requestHash) {
          trace?.phase();
          await log("conflict");
          throw Error("Command ID conflict");
        }
        const original = await db.get(actor, key(found.version));
        integrity(original && original.hash === found.hash, "Receipt mismatch");
        await checkStoredLink(db, original, actor);
        integrity(
          original.id === id &&
            original.caller === caller &&
            original.version === found.version &&
            digest(original.command) === digest(command),
          "Receipt integrity failure",
        );
        trace?.phase();
        await log("duplicate");
        if (trace) trace.version = original.version;
        return original;
      }
      const [head] = await db.list(actor, "v", true, checkVersionKey);
      if (head) {
        await checkStoredLink(db, head, actor);
        // A partial restore can leave the transition without its deduplication key.
        const receipt = await db.get(actor, "c" + head.id);
        integrity(matchesReceipt(receipt, head), "Head receipt mismatch");
      }
      trace?.phase();
      const version = (head?.version ?? 0) + 1;
      let state: S;
      let messages: readonly Message[];
      try {
        check(!head || head.code === def.version, "Actor code version changed");
        trace?.phase("reduceMs");
        state = def.reduce(
          structuredClone(head ? head.state : def.initial),
          structuredClone(command),
        );
        messages = plan(def, actor, state, command);
        trace?.phase();
        check(
          (messages.length ? Buffer.byteLength(canonical(messages)) : 0) +
            Buffer.byteLength(canonical(state)) +
            Buffer.byteLength(canonical(command)) <
            300000,
          "Transition too large",
        );
      } catch (e) {
        trace?.phase();
        await log("rejected");
        throw e;
      }
      const outbox: Record<string, unknown> = {};
      if (messages.length) {
        check(db.pending && db.dismiss, "Store does not support delivery");
        const backlog = await db.pending(actor, MAX_PENDING);
        if (backlog.length + messages.length > MAX_PENDING) {
          await log("contention");
          throw Error("Outbox full. Drain before retrying");
        }
        messages.forEach((item, index) => {
          outbox[messageKey(version, index, item)] = { version, index };
        });
      }
      const data = {
        ...(messages.length ? { messages } : {}),
        ...request,
        attempt,
        time,
        version,
        state,
        code: def.version,
        previous: head?.hash ?? "",
      };
      const entry = { ...data, hash: digest(data) };
      trace?.phase("commitMs");
      if (
        await db.insert(actor, {
          ...outbox,
          [key(version)]: entry,
          ["c" + id]: {
            version,
            hash: entry.hash,
            requestHash: meta.requestHash,
          },
          ["a" + attempt]: { ...meta, outcome: "committed", version },
        })
      ) {
        if (trace) {
          trace.version = version;
          trace.unresolved = false;
          trace.outcome = "committed";
        }
        return entry;
      }
      trace?.phase();
      await new Promise((r) =>
        setTimeout(r, Math.random() * Math.min(250, 2 ** i)),
      );
    }
    await log("contention");
    throw Error("Retry with the same command ID");
  } catch (error) {
    if (trace && trace.outcome === "error" && error instanceof IntegrityError)
      trace.integrityFailure = true;
    throw error;
  } finally {
    if (observer && trace) trace.emit(observer, attempt, digest([actor, id]));
  }
}
export function inspect(entries: Entry[]) {
  check(Array.isArray(entries) && entries.length, "Empty history");
  const actor = validateId(entries[0].actor);
  let previous = "";
  const ids = new Set<string>();
  const attemptIds = new Set<string>();
  for (const [i, { hash, ...data }] of entries.entries()) {
    check(
      data.actor === actor &&
        data.version === i + 1 &&
        data.previous === previous &&
        hasEntryFields(data) &&
        digest(data) === hash &&
        !ids.has(data.id) &&
        !attemptIds.has(data.attempt),
      "Invalid history at version " + (i + 1),
    );
    ids.add(data.id);
    attemptIds.add(data.attempt);
    previous = hash;
  }
  return { actor, version: entries.length, hash: previous };
}
export function checkpoint(entries: Entry[], privateKey: string) {
  const head = inspect(entries);
  return {
    ...head,
    signature: sign(null, Buffer.from(canonical(head)), privateKey).toString(
      "base64",
    ),
  };
}
export function verifyHistory(
  entries: Entry[],
  proof: ReturnType<typeof checkpoint>,
  publicKey: string,
  records?: unknown,
) {
  const { signature, ...head } = proof;
  check(typeof signature === "string", "Invalid signature");
  const bytes = Buffer.from(signature, "base64");
  // The decoder can ignore trailing data after padding.
  check(
    bytes.toString("base64") === signature &&
      verify(null, Buffer.from(canonical(head)), publicKey, bytes),
    "Invalid signature",
  );
  check(canonical(inspect(entries)) === canonical(head), "Checkpoint mismatch");
  if (records !== undefined) checkCommitLinks(entries, records);
  return head;
}

export function verifyContinuity(
  entries: Entry[],
  proof: ReturnType<typeof checkpoint>,
  publicKey: string,
  trusted: ReturnType<typeof checkpoint>,
  records?: unknown,
) {
  const head = verifyHistory(entries, proof, publicKey, records);
  checkPrefix(entries, trusted, publicKey);
  return head;
}

function checkPrefix(
  entries: Entry[],
  trusted: ReturnType<typeof checkpoint>,
  publicKey: string,
) {
  check(entries.length >= trusted.version, "Stale checkpoint");
  verifyHistory(entries.slice(0, trusted.version), trusted, publicKey);
}

function isSha256(value: unknown) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

export function reconcileAttempts(
  entries: Entry[],
  proof: ReturnType<typeof checkpoint>,
  publicKey: string,
  records: unknown,
) {
  check(Array.isArray(records), "Expected an attempt array");
  const head = verifyHistory(entries, proof, publicKey, records);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const unresolved = [];
  for (const record of records) {
    if (record.outcome !== "unresolved") continue;
    const { id, attempt }: { id: string; attempt: string } = record;
    const entry = byId.get(id);
    if (!entry) {
      unresolved.push({ id, attempt, status: "absent" } as const);
      continue;
    }
    const { actor, command, caller } = entry;
    const matches =
      caller === record.caller &&
      digest({ actor, id, command, caller }) === record.requestHash;
    unresolved.push({
      id,
      attempt,
      status: matches ? "matched" : "conflict",
      version: entry.version,
      committedAttempt: entry.attempt,
    } as const);
  }
  return { head, unresolved };
}

export function checkSource(
  actor: string,
  entries: Entry[],
  proof: ReturnType<typeof checkpoint>,
  publicKey: string,
  records: unknown,
  trusted?: ReturnType<typeof checkpoint>,
) {
  validateId(actor);
  const { head, unresolved } = reconcileAttempts(
    entries,
    proof,
    publicKey,
    records,
  );
  check(head.actor === actor, "Source actor mismatch");
  if (trusted !== undefined) checkPrefix(entries, trusted, publicKey);
  check(!unresolved.length, "Unresolved source attempts");
  return head;
}

function checkCommitLinks(entries: Entry[], records: unknown) {
  check(Array.isArray(records), "Expected an attempt array");
  const seen = new Set<string>();
  const committed = new Set<number>();
  const requests = new Map<string, { caller: string; requestHash: string }>();
  for (const record of records) {
    check(
      typeof record?.attempt === "string" &&
        record.attempt.length &&
        !seen.has(record.attempt),
      "Invalid or duplicate attempt ID",
    );
    seen.add(record.attempt);
    check(
      record.outcome === "unresolved" ||
        terminalOutcomes.includes(record.outcome),
      "Unknown attempt outcome",
    );
    check(
      isId(record.attempt) &&
        isId(record.id) &&
        isId(record.caller) &&
        isAttemptTime(record.time) &&
        hasOnlyAttemptFields(record, true),
      "Invalid attempt metadata",
    );
    if (record.outcome !== "committed") {
      check(!Object.hasOwn(record, "version"), "Unexpected attempt version");
      // These outcomes have no committed request to compare against.
      if (["rejected", "contention", "unresolved"].includes(record.outcome))
        check(isSha256(record.requestHash), "Invalid attempt metadata");
      continue;
    }
    const { version } = record;
    check(
      Number.isSafeInteger(version) &&
        version > 0 &&
        version <= entries.length &&
        !committed.has(version),
      "Invalid or duplicate committed attempt version",
    );
    const entry = entries[version - 1];
    const { id, caller } = entry;
    check(
      record.attempt === entry.attempt &&
        record.time === entry.time &&
        record.id === id &&
        record.caller === caller &&
        record.requestHash === entryRequestHash(entry),
      "Attempt mismatch at version " + version,
    );
    committed.add(version);
    requests.set(id, { caller, requestHash: record.requestHash });
  }
  check(committed.size === entries.length, "Missing committed attempt");
  // Attempts can arrive in any order. Match retries only to verified commits.
  for (const record of records) {
    const original = requests.get(record.id);
    if (record.outcome === "conflict") {
      check(
        original &&
          isSha256(record.requestHash) &&
          original.requestHash !== record.requestHash,
        "Conflict attempt mismatch",
      );
      continue;
    }
    if (record.outcome !== "duplicate") continue;
    check(
      original &&
        original.caller === record.caller &&
        original.requestHash === record.requestHash,
      "Duplicate attempt mismatch",
    );
  }
}
export function replay<S, C>(
  def: Actor<S, C>,
  entries: Entry[],
  version = entries.length,
) {
  inspect(entries);
  check(
    Number.isSafeInteger(version) && version >= 0 && version <= entries.length,
    "Invalid version",
  );
  let state = structuredClone(def.initial);
  for (const e of entries.slice(0, version)) {
    check(e.code === def.version, "Actor code version changed");
    state = def.reduce(state, structuredClone(e.command) as C);
    check(
      digest(plan(def, e.actor, state, e.command as C)) ===
        digest(e.messages ?? []),
      "Message replay diverged at " + e.version,
    );
    check(digest(state) === digest(e.state), "Replay diverged at " + e.version);
  }
  return state;
}
