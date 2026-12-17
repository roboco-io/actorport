// WASI cannot spawn Rust. The runner supplies each observation and expectation.
package main

import (
	"encoding/json"
	"fmt"
	"os"
)

type observation struct {
	Status        int
	Output, Error string
}

func main() {
	var cases []struct {
		ID               string
		Expected, Actual observation
	}
	if json.NewDecoder(os.Stdin).Decode(&cases) != nil || len(cases) == 0 {
		os.Exit(1)
	}
	for _, c := range cases {
		if c.Expected != c.Actual {
			fmt.Fprintln(os.Stderr, "mismatch:", c.ID)
			os.Exit(1)
		}
	}
}
