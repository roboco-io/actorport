import {
  attempts,
  digest,
  inspect,
  type Entry,
  checkEmpty,
  checkReceipts,
  history,
  invoke,
  validateId,
  type Actor,
  type Observer,
  type Store,
} from "./index";
export async function execute(
  db: Store,
  def: Actor<any, any>,
  input: any,
  observer?: Observer,
) {
  const { op, actor, id, command, caller } = input;
  validateId(actor);
  switch (op) {
    case "check-empty":
      return checkEmpty(db, actor);
    case "check-receipts":
      return checkReceipts(db, actor);
    case "call":
      if (typeof id === "string" && id.startsWith("delivery:"))
        throw Error("Reserved delivery ID");
      return invoke(db, def, actor, id, command, caller, observer);
    case "history":
      return input.page === undefined
        ? history(db, actor)
        : historyPage(db, actor, input.page);
    case "attempts":
      const result = await attempts(db, actor);
      if (
        result.length > 4096 ||
        Buffer.byteLength(JSON.stringify(result)) > 4 * 1024 * 1024
      )
        throw Error("Attempts response limit exceeded. Use an offline export.");
      return result;
    default:
      throw Error("Unknown operation");
  }
}

// Cursors are public read positions, never permissions. Each invocation must
// independently authorize the actor. Always derive storage keys locally.
type Head = { actor: string; version: number; hash: string };
type Cursor = Head & { after: number; previous: string };
type Page = { head: Head | null; entries: Entry[]; next: Cursor | null };
const key = (version: number) => "v" + String(version).padStart(16, "0");
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const hash = (value: unknown) =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
function matches(row: Entry, actor: string, version: number) {
  if (
    !row ||
    row.actor !== actor ||
    row.version !== version ||
    !positive(version)
  )
    return false;
  const { hash: claimed, ...body } = row;
  return digest(body) === claimed;
}
async function historyPage(
  db: Store,
  actor: string,
  page: true | Cursor,
): Promise<Page> {
  let head: Head,
    after = 0,
    previous = "";
  if (page === true) {
    const [last] = await db.list(actor, "v", true, (k, row) => {
      if (!matches(row, actor, row?.version) || key(row.version) !== k)
        throw Error("Invalid history head");
    });
    if (!last) return { head: null, entries: [], next: null };
    head = { actor, version: last.version, hash: last.hash };
  } else {
    if (
      !page ||
      page.actor !== actor ||
      !positive(page.version) ||
      !positive(page.after) ||
      page.after >= page.version ||
      !hash(page.hash) ||
      !hash(page.previous)
    )
      throw Error("Invalid history cursor");
    head = { actor, version: page.version, hash: page.hash };
    after = page.after;
    previous = page.previous;
    const pinned = await db.get(actor, key(page.version));
    const preceding = await db.get(actor, key(after));
    if (
      !matches(pinned, actor, page.version) ||
      pinned.hash !== head.hash ||
      !matches(preceding, actor, after) ||
      preceding.hash !== previous
    )
      throw Error("History cursor mismatch");
  }
  const entries: Entry[] = [];
  let bytes = 2048; // Two actor IDs, version numbers, hashes and the JSON envelope.
  while (after < head.version && entries.length < 32) {
    const row: Entry = await db.get(actor, key(after + 1));
    if (!matches(row, actor, after + 1) || row.previous !== previous)
      throw Error("Invalid history at version " + (after + 1));
    bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
    if (bytes > 1024 * 1024) {
      if (!entries.length)
        throw Error("Single history entry exceeds page limit");
      break;
    }
    entries.push(row);
    previous = row.hash;
    after++;
  }
  if (after === head.version && previous !== head.hash)
    throw Error("History head mismatch");
  return {
    head,
    entries,
    next: after === head.version ? null : { ...head, after, previous },
  };
}

export async function fetchHistory(
  actor: string,
  send: (cursor: true | Cursor) => Promise<Page | Entry[]>,
): Promise<Entry[]> {
  const rows: Entry[] = [];
  let page: true | Cursor = true;
  for (;;) {
    const result = await send(page);
    if (Array.isArray(result)) {
      // Earlier workers ignore page and return an entire array.
      if (page !== true || (result.length && inspect(result).actor !== actor))
        throw Error("Unexpected history response");
      return result;
    }
    const { head, entries, next }: Page = result;
    if (
      !head &&
      page === true &&
      Array.isArray(entries) &&
      !entries.length &&
      next === null
    )
      return [];
    if (
      !head ||
      head.actor !== actor ||
      !positive(head.version) ||
      !hash(head.hash) ||
      !Array.isArray(entries) ||
      !entries.length ||
      entries.length > 32 ||
      rows.length + entries.length > head.version ||
      entries[0].version !== rows.length + 1 ||
      (page !== true &&
        (head.hash !== page.hash || head.version !== page.version))
    )
      throw Error("Invalid history page");
    rows.push(...entries);
    if (!next) {
      if (next !== null || digest(inspect(rows)) !== digest(head))
        throw Error("Incomplete history response");
      return rows;
    }
    if (
      next.after !== rows.length ||
      next.after >= head.version ||
      next.actor !== actor ||
      next.previous !== rows.at(-1)?.hash ||
      next.hash !== head.hash ||
      next.version !== head.version
    )
      throw Error("Invalid history cursor");
    page = next;
  }
}
