// Run from the repository root with the native Rust worker path.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"reflect"
	"time"
)

func must(err error) {
	if err != nil {
		panic(err)
	}
}

func fixture(name string) []byte {
	b, err := os.ReadFile("protocol/" + name + ".json")
	must(err)
	return b
}

func main() {
	sample := fixture("counter-event")
	var cases []struct {
		ID      string
		Replace []string
		Error   string
		Reply   map[string]any
	}
	must(json.Unmarshal(fixture("counter-worker"), &cases))
	if len(cases) == 0 {
		panic("empty suite")
	}
	for _, v := range cases {
		input := sample
		if v.Replace != nil {
			before := []byte(v.Replace[0])
			if bytes.Count(sample, before) != 1 {
				panic(v.ID)
			}
			input = bytes.Replace(sample, before, []byte(v.Replace[1]), 1)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		cmd := exec.CommandContext(ctx, os.Args[1], "--local")
		cmd.Stdin = bytes.NewReader(input)
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		output, err := cmd.Output()
		cancel()
		if v.Error != "" {
			if cmd.ProcessState == nil || cmd.ProcessState.ExitCode() != 1 || len(output) != 0 || stderr.String() != fmt.Sprintf("Error: %q\n", v.Error) {
				panic(v.ID)
			}
			continue
		}
		must(err)
		var request, actual map[string]any
		must(json.Unmarshal(input, &request))
		v.Reply["binding"] = request["binding"]
		must(json.Unmarshal(output, &actual))
		if !reflect.DeepEqual(actual, v.Reply) {
			panic(v.ID)
		}
	}
}
