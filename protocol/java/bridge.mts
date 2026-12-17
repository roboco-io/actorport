import { execFileSync } from "node:child_process";
import { run } from "../counter_frame.mts";

run(({ binding, state, input }) => {
  const args = Buffer.alloc(16);
  args.writeBigInt64BE(BigInt(state));
  args.writeBigInt64BE(BigInt(input), 8);
  const output = execFileSync(
    process.argv[2],
    ["-cp", process.argv[3], "Counter"],
    {
      input: args,
      timeout: 3000,
      maxBuffer: 1024,
      encoding: "utf8",
    },
  );
  const messages: [string, number][] | null = JSON.parse(output);
  if (messages === null) return { binding, kind: "reject", reason: "range" };
  const total = messages[0][1];
  const [tenant, , key] = binding.actor;
  const plan = messages.map(([operation, value]) => ({
    kind: "message",
    target: [tenant, "observer", key],
    operation,
    commandSchema: "event-1",
    input: value,
  }));
  return { binding, kind: "proposal", state: total, result: total, plan };
});
