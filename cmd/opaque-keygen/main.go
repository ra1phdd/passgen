package main

import (
	"fmt"
	"os"

	appopaque "github.com/ra1phdd/passgen/internal/core/opaque"
)

func main() {
	server, err := appopaque.New("")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	if _, err := os.Stdout.WriteString(server.MaterialHex() + "\n"); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
