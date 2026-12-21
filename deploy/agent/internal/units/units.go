// Package units holds the systemd units setup installs into
// /etc/systemd/system: the agent and the guard that undoes a failed
// self-update.
package units

import (
	"embed"
	"io/fs"
	"sort"
)

//go:embed files/*
var files embed.FS

// Names lists the unit files.
func Names() []string {
	ents, _ := fs.ReadDir(files, "files")
	var out []string
	for _, e := range ents {
		out = append(out, e.Name())
	}
	sort.Strings(out)
	return out
}

// Content returns one unit file.
func Content(name string) ([]byte, error) {
	return files.ReadFile("files/" + name)
}
