import { createHash, randomUUID, sign, verify } from "node:crypto";

export interface Actor<S, C> {
  version: string;
  initial: S;
  reduce(state: S, command: C): S;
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
  hash: string;
};
export interface Store {
  get(actor: string, key: string): Promise<any>;
  list(actor: string, prefix: string, last?: boolean): Promise<any[]>;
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
const key = (v: number) => "v" + String(v).padStart(16, "0");
export function validateId(x: string) {
  check(
    typeof x === "string" && /^[a-zA-Z0-9_.:@/-]{1,200}$/.test(x),
    "Invalid identifier",
  );
  return x;
}

export async function invoke<S, C>(
  db: Store,
  def: Actor<S, C>,
  actor: string,
  id: string,
  command: C,
  caller: string,
): Promise<Entry> {
  validateId(actor);
  validateId(id);
  validateId(caller);
  validateId(def.version);
  const attempt = randomUUID(),
    time = new Date().toISOString();
  const request = { actor, id, command, caller };
  const meta = { id, attempt, time, caller, requestHash: digest(request) };
  const log = async (outcome: string) =>
    db.insert(actor, { ["a" + attempt]: { ...meta, outcome } });
  for (let i = 0; i < 16; i++) {
    const found = await db.get(actor, "c" + id);
    if (found) {
      if (found.requestHash !== meta.requestHash) {
        await log("conflict");
        throw Error("Command ID conflict");
      }
      const original = await db.get(actor, key(found.version));
      check(original && original.hash === found.hash, "Receipt mismatch");
      await log("duplicate");
      return original;
    }
    const [head] = await db.list(actor, "v", true);
    const version = (head?.version ?? 0) + 1;
    let state: S;
    try {
      check(!head || head.code === def.version, "Actor code version changed");
      state = def.reduce(
        structuredClone(head ? head.state : def.initial),
        structuredClone(command),
      );
      check(
        Buffer.byteLength(canonical(state)) +
          Buffer.byteLength(canonical(command)) <
          300000,
        "Transition too large",
      );
    } catch (e) {
      await log("rejected");
      throw e;
    }
    const data = {
      ...request,
      attempt,
      time,
      version,
      state,
      code: def.version,
      previous: head?.hash ?? "",
    };
    const entry = { ...data, hash: digest(data) };
    if (
      await db.insert(actor, {
        [key(version)]: entry,
        ["c" + id]: {
          version,
          hash: entry.hash,
          requestHash: meta.requestHash,
        },
        ["a" + attempt]: { ...meta, outcome: "committed", version },
      })
    )
      return entry;
    await new Promise((r) =>
      setTimeout(r, Math.random() * Math.min(250, 2 ** i)),
    );
  }
  await log("contention");
  throw Error("Retry with the same command ID");
}
export function inspect(entries: Entry[]) {
  check(Array.isArray(entries) && entries.length, "Empty history");
  const actor = validateId(entries[0].actor);
  let previous = "";
  const ids = new Set<string>();
  for (const [i, { hash, ...data }] of entries.entries()) {
    check(
      data.actor === actor &&
        data.version === i + 1 &&
        data.previous === previous &&
        digest(data) === hash &&
        !ids.has(data.id),
      "Invalid history at version " + (i + 1),
    );
    ids.add(data.id);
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
) {
  const { signature, ...head } = proof;
  check(
    verify(
      null,
      Buffer.from(canonical(head)),
      publicKey,
      Buffer.from(signature, "base64"),
    ),
    "Invalid signature",
  );
  check(canonical(inspect(entries)) === canonical(head), "Checkpoint mismatch");
  return head;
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
    check(digest(state) === digest(e.state), "Replay diverged at " + e.version);
  }
  return state;
}
