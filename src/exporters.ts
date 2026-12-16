import { SpanStatusCode, trace, type Tracer } from "@opentelemetry/api";
import type { CommandEvent, Observer } from "./telemetry";

function failed(event: CommandEvent) {
  return event.outcome === "error" || event.outcome === "contention";
}

// Explicit allowlist. Do not serialize future event properties by default.
function diagnostic(e: CommandEvent) {
  return {
    event: "actorport.command",
    time: new Date().toISOString(),
    outcome: e.outcome,
    attemptId: e.attemptId,
    commandHash: e.commandHash,
    version: e.version,
    retries: e.retries,
    durationMs: e.durationMs,
    readMs: e.readMs,
    reduceMs: e.reduceMs,
    commitMs: e.commitMs,
    unresolved: e.unresolved,
    integrityFailure: e.integrityFailure,
  };
}

export const localObserver: Observer = (event) => {
  if (process.stderr.writableNeedDrain) return;
  process.stderr.write(JSON.stringify(diagnostic(event)) + "\n");
};

export const cloudObserver: Observer = (event) => {
  const FunctionName = process.env.AWS_LAMBDA_FUNCTION_NAME;
  if (!FunctionName || process.stdout.writableNeedDrain) return;
  const counts = {
    Commands: 1,
    Commits: Number(event.outcome === "committed"),
    Duplicates: Number(event.outcome === "duplicate"),
    Conflicts: Number(event.outcome === "conflict"),
    Rejected: Number(event.outcome === "rejected"),
    Retries: event.retries,
    Failures: Number(failed(event)),
    UnresolvedAttempts: Number(event.unresolved),
    IntegrityFailures: Number(event.integrityFailure),
  };
  const timings = {
    DurationMs: event.durationMs,
    ReadMs: event.readMs,
    ReduceMs: event.reduceMs,
    CommitMs: event.commitMs,
  };
  const data = {
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [
        {
          Namespace: "ActorPort",
          Dimensions: [["FunctionName"]],
          Metrics: [
            ...Object.keys(counts).map((Name) => ({ Name, Unit: "Count" })),
            ...Object.keys(timings).map((Name) => ({
              Name,
              Unit: "Milliseconds",
            })),
            { Name: "PeakMemoryMiB", Unit: "Megabytes" },
          ],
        },
      ],
    },
    FunctionName,
    revision: process.env.AWS_LAMBDA_FUNCTION_VERSION,
    ...counts,
    ...timings,
    PeakMemoryMiB: process.resourceUsage().maxRSS / 1024,
    detail: diagnostic(event),
  };
  process.stdout.write(JSON.stringify(data) + "\n");
};

// The application owns the provider, sampling policy, queue and transport.
export function traceObserver(
  tracer: Tracer = trace.getTracer("actorport"),
): Observer {
  return (e) => {
    const end = Date.now();
    const span = tracer.startSpan("actorport.command", {
      startTime: end - e.durationMs,
      attributes: {
        "actorport.command.hash": e.commandHash,
        "actorport.attempt.id": e.attemptId,
        "actorport.outcome": e.outcome,
        "actorport.retries": e.retries,
        "actorport.unresolved": e.unresolved,
        "actorport.integrity_failure": e.integrityFailure,
        "actorport.read_ms": e.readMs,
        "actorport.reduce_ms": e.reduceMs,
        "actorport.commit_ms": e.commitMs,
        ...(e.version === undefined ? {} : { "actorport.version": e.version }),
      },
    });
    try {
      if (failed(e)) span.setStatus({ code: SpanStatusCode.ERROR });
    } finally {
      span.end(end);
    }
  };
}
