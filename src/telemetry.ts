export type CommandEvent = Readonly<{
  outcome:
    | "committed"
    | "duplicate"
    | "conflict"
    | "rejected"
    | "contention"
    | "error";
  attemptId: string;
  commandHash: string;
  version?: number;
  retries: number;
  durationMs: number;
  readMs: number;
  reduceMs: number;
  commitMs: number;
  unresolved: boolean;
  integrityFailure: boolean;
}>;
export type Observer = (event: CommandEvent) => void;

type Phase = "readMs" | "reduceMs" | "commitMs";

export class CommandTrace {
  private readonly start = performance.now();
  private readonly durations = { readMs: 0, reduceMs: 0, commitMs: 0 };
  private active?: Phase;
  private since = this.start;
  retries = 0;
  unresolved = false;
  integrityFailure = false;
  outcome: CommandEvent["outcome"] = "error";
  version?: number;

  phase(next?: Phase) {
    const now = performance.now();
    if (this.active) this.durations[this.active] += now - this.since;
    this.active = next;
    this.since = now;
  }

  emit(observer: Observer, attemptId: string, commandHash: string) {
    this.phase();
    const event: CommandEvent = {
      attemptId,
      commandHash,
      outcome: this.outcome,
      retries: this.retries,
      durationMs: performance.now() - this.start,
      ...this.durations,
      unresolved: this.unresolved,
      integrityFailure: this.integrityFailure,
      ...(this.version === undefined ? {} : { version: this.version }),
    };
    // Observers are best effort. Their failures cannot change the command result.
    try {
      Promise.resolve(observer(event)).catch(() => {});
    } catch {}
  }
}
