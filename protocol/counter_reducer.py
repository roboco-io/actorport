"""RFC 0001 counter v1 for assignments admitted by the worker."""


def reduce_counter(request):
    binding = request["binding"]
    tenant, _, key = binding["actor"]
    delta = request["input"]
    total = request["state"] + delta
    if abs(total) > 9007199254740991:
        return {"binding": binding, "kind": "reject", "reason": "range"}

    plan = [
        {"kind": "message", "target": [tenant, "observer", key],
         "operation": operation, "commandSchema": "event-1", "input": value}
        for operation, value in (("total", total), ("change", delta))
    ]
    return {"binding": binding, "kind": "proposal", "state": total,
            "result": total, "plan": plan}
