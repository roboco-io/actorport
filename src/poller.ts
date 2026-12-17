import { drain, type Resolver } from "./delivery";
import { MAX_PENDING, validateId, type Store } from "./index";
export type BatchResult = { delivered: number; failed: number };
export function scope(senders: readonly string[], limit: number) {
  if (
    !Array.isArray(senders) ||
    senders.length < 1 ||
    senders.length > 16 ||
    new Set(senders).size !== senders.length
  )
    throw Error("Provide 1–16 distinct senders");
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PENDING)
    throw Error("Invalid batch limit");
  return senders.map(validateId);
}
export async function tick(
  db: Store,
  senders: readonly string[],
  resolve: Resolver,
  { limit = 16, now = Date.now() } = {},
): Promise<BatchResult> {
  const ids = scope(senders, limit);
  if (typeof resolve !== "function" || !Number.isSafeInteger(now) || now < 0)
    throw Error("Invalid route or clock");
  const results = await Promise.allSettled(
    ids.map((sender) => drain(db, sender, resolve, { limit, now })),
  );
  const batch = { delivered: 0, failed: 0 };
  for (const result of results) {
    if (result.status === "fulfilled") batch.delivered += result.value.length;
    else batch.failed++;
  }
  return batch;
}
export function startPoller(
  db: Store,
  senders: readonly string[],
  resolve: Resolver,
  {
    intervalMs = 1000,
    limit = 16,
    onResult,
  }: {
    intervalMs?: number;
    limit?: number;
    onResult?: (batch: BatchResult) => void;
  } = {},
) {
  if (
    !Number.isInteger(intervalMs) ||
    intervalMs < 10 ||
    intervalMs > 2147483647 ||
    typeof resolve !== "function"
  )
    throw Error("Invalid interval or resolver");
  const ids = scope(senders, limit);
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: Promise<void>;
  const run = async () => {
    const result = await tick(db, ids, resolve, { limit });
    if (onResult)
      try {
        Promise.resolve(onResult(result)).catch(() => {});
      } catch {}
    if (!stopped)
      timer = setTimeout(() => {
        active = run();
      }, intervalMs);
  };
  active = run();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await active;
  };
}
