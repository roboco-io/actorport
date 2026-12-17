import { randomUUID } from "node:crypto";
import {
  canonical,
  digest,
  history,
  invoke,
  replay,
  validateId,
  type Actor,
  type Entry,
  type Store,
} from "./index";

export type Effect = { kind: "model" | "tool"; name: string; input: unknown };
type Command =
  | { op: "begin"; step: number; claim: string; effect: Effect }
  | {
      op: "finish";
      step: number;
      claim: string;
      result: unknown;
      origin: "provider" | "reconciled";
    };
type Cursor = { next: number; pending: string | null };
export type Turn = {
  step: number;
  effect: Effect;
  claim: string;
  completion: null | { result: unknown; origin: "provider" | "reconciled" };
};

const actor: Actor<Cursor, Command> = {
  version: "agent-1",
  initial: { next: 1, pending: null },
  reduce(cursor, cmd) {
    if (cmd.step !== cursor.next) throw Error("Out-of-order step");
    if (cmd.op === "begin" && !cursor.pending) {
      validateId(cmd.claim);
      checkEffect(cmd.effect);
      return { next: cursor.next, pending: cmd.claim };
    }
    if (cmd.op === "finish" && cursor.pending && cursor.pending === cmd.claim) {
      if (!["reconciled", "provider"].includes(cmd.origin))
        throw Error("Invalid completion");
      canonical(cmd.result);
      return { next: cursor.next + 1, pending: null };
    }
    throw Error("Invalid session transition");
  },
};

function checkEffect(e: Effect) {
  if (!["model", "tool"].includes(e.kind)) throw Error("Invalid effect kind");
  validateId(e.name);
  canonical(e.input);
}

export function playback(entries: Entry[]): Turn[] {
  if (!entries.length) return [];
  replay(actor, entries);
  const turns: Turn[] = [];
  for (const entry of entries) {
    const cmd = entry.command as Command;
    if (
      entry.caller !== entries[0].caller ||
      entry.id !== cmd.op + "-" + cmd.step
    )
      throw Error("Unexpected session entry");
    if (cmd.op === "begin")
      turns.push({
        step: cmd.step,
        effect: structuredClone(cmd.effect),
        claim: cmd.claim,
        completion: null,
      });
    else
      turns[cmd.step - 1].completion = {
        result: structuredClone(cmd.result),
        origin: cmd.origin,
      };
  }
  return turns;
}

export class PendingEffectError extends Error {
  constructor(public readonly claim: string) {
    super(
      "External outcome unknown. Reconcile the original provider request before proceeding.",
    );
  }
}

export class AgentSession {
  constructor(
    private readonly store: Store,
    private readonly actorId: string,
    private readonly caller: string,
  ) {
    validateId(actorId);
    validateId(caller);
  }

  async turns() {
    const entries = await history(this.store, this.actorId);
    if (entries.some((e) => e.caller !== this.caller))
      throw Error("Session caller mismatch");
    return playback(entries);
  }

  private async lookup(step: number, effect: Effect) {
    if (!Number.isSafeInteger(step) || step < 1)
      throw Error("Expected positive step");
    checkEffect(effect);
    const turns = await this.turns();
    const turn = turns[step - 1];
    if (turn && digest(turn.effect) !== digest(effect))
      throw Error("Step input changed");
    if (!turn && step !== turns.length + 1) throw Error("Out-of-order step");
    return turn;
  }

  private async record(cmd: Command) {
    return invoke(
      this.store,
      actor,
      this.actorId,
      cmd.op + "-" + cmd.step,
      cmd,
      this.caller,
    );
  }

  async run(
    step: number,
    effect: Effect,
    perform: (input: unknown, claim: string) => Promise<unknown>,
  ): Promise<unknown> {
    canonical(effect);
    const request = structuredClone(effect);
    const previous = await this.lookup(step, request);
    if (previous?.completion) return previous.completion.result;
    if (previous) throw new PendingEffectError(previous.claim);
    const claim = randomUUID();
    // The unique claim changes the fingerprint, so a racing sender cannot
    // receive a duplicate receipt and mistake it for permission to run.
    try {
      await this.record({ op: "begin", step, effect: request, claim });
    } catch (error) {
      const winner = await this.lookup(step, request);
      if (winner?.completion) return winner.completion.result;
      if (winner) throw new PendingEffectError(winner.claim);
      throw error;
    }
    try {
      const result = await perform(structuredClone(request.input), claim);
      canonical(result);
      const stored = structuredClone(result);
      await this.record({
        op: "finish",
        step,
        claim,
        result: stored,
        origin: "provider",
      });
      return stored;
    } catch {
      throw new PendingEffectError(claim);
    }
  }

  async settle(
    step: number,
    effect: Effect,
    claim: string,
    result: unknown,
  ): Promise<void> {
    canonical(effect);
    canonical(result);
    const snapshot = structuredClone(result);
    const turn = await this.lookup(step, structuredClone(effect));
    if (!turn || turn.claim !== claim) throw Error("Unknown claim");
    if (turn.completion) {
      if (digest(turn.completion.result) !== digest(snapshot))
        throw Error("Step already completed with another result");
      return;
    }
    await this.record({
      op: "finish",
      step,
      claim,
      result: snapshot,
      origin: "reconciled",
    });
  }
}
