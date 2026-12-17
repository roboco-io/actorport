"""One framed assignment from the trusted host, one proposal, then exit."""
import json
import sys

from counter_reducer import reduce_counter

stream = sys.stdin.buffer
header = stream.read(4)
size = int.from_bytes(header, "big")
if len(header) != 4 or not 0 < size <= 5_000_000:
    raise SystemExit("size")
body = stream.read(size)
if len(body) != size or stream.read(1):
    raise SystemExit("frame")
reply = json.dumps(reduce_counter(json.loads(body)), ensure_ascii=False,
                   separators=(",", ":")).encode()
if len(reply) > 5_000_000:
    raise SystemExit("size")
sys.stdout.buffer.write(len(reply).to_bytes(4, "big") + reply)
