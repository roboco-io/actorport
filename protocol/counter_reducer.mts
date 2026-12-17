/** RFC 0001 counter v1. The Rust host admits the assignment first. */
type Assignment = {
  binding: { actor: [string, string, string] };
  state: number;
  input: number;
};

export function reduceCounter({ binding, state, input }: Assignment) {
  const total = state + input;
  if (!Number.isSafeInteger(total))
    return { binding, kind: "reject", reason: "range" };
  const [tenant, , key] = binding.actor;
  const message = (operation: string, value: number) => ({
    kind: "message",
    target: [tenant, "observer", key],
    operation,
    commandSchema: "event-1",
    input: value,
  });
  return {
    binding,
    kind: "proposal",
    state: total,
    result: total,
    plan: [message("total", total), message("change", input)],
  };
}
