// Single-use RFC 0001 process for Rust-admitted counter assignments.
package main

import (
	"encoding/binary"
	"encoding/json"
	"io"
	"os"
)

const maxFrame = 5_000_000
const limit = 9_007_199_254_740_991

type assignment struct {
	Binding      json.RawMessage
	State, Input *int64
}

func reduce(binding json.RawMessage, actor []string, state, delta int64) map[string]any {
	total := state + delta
	if total < -limit || total > limit {
		return map[string]any{"binding": binding, "kind": "reject", "reason": "range"}
	}
	message := func(operation string, value int64) map[string]any {
		return map[string]any{"kind": "message", "target": []string{actor[0], "observer", actor[2]}, "operation": operation, "commandSchema": "event-1", "input": value}
	}
	return map[string]any{"binding": binding, "kind": "proposal", "state": total, "result": total, "plan": []any{message("total", total), message("change", delta)}}
}

func valid(n *int64) bool { return n != nil && *n >= -limit && *n <= limit }

func main() {
	var size uint32
	if binary.Read(os.Stdin, binary.BigEndian, &size) != nil || size == 0 || size > maxFrame {
		os.Exit(1)
	}
	body := make([]byte, size)
	if _, err := io.ReadFull(os.Stdin, body); err != nil {
		os.Exit(1)
	}
	var extra [1]byte
	if n, err := os.Stdin.Read(extra[:]); n != 0 || err != io.EOF {
		os.Exit(1)
	}

	var request assignment
	var binding struct{ Actor []string }
	if json.Unmarshal(body, &request) != nil || json.Unmarshal(request.Binding, &binding) != nil ||
		len(binding.Actor) != 3 || !valid(request.State) || !valid(request.Input) {
		os.Exit(1)
	}
	reply, err := json.Marshal(reduce(request.Binding, binding.Actor, *request.State, *request.Input))
	if err != nil || len(reply) > maxFrame {
		os.Exit(1)
	}
	if binary.Write(os.Stdout, binary.BigEndian, uint32(len(reply))) != nil {
		os.Exit(1)
	}
	if _, err := os.Stdout.Write(reply); err != nil {
		os.Exit(1)
	}
}
