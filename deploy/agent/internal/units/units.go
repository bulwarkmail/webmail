// Package units holds the systemd units setup installs into
// /etc/systemd/system: the agent and the guard that undoes a failed
// self-update, and for machine images the first boot and the console
// banner.
package units

import (
	"embed"
	"io/fs"
	"sort"
)

//go:embed files/* image/*
var files embed.FS

func names(dir string) []string {
	ents, _ := fs.ReadDir(files, dir)
	var out []string
	for _, e := range ents {
		out = append(out, e.Name())
	}
	sort.Strings(out)
	return out
}

// Names lists the units of every install.
func Names() []string { return names("files") }

// ImageNames lists the units only machine images have.
func ImageNames() []string { return names("image") }

// Content returns one unit file.
func Content(name string) ([]byte, error) {
	if b, err := files.ReadFile("files/" + name); err == nil {
		return b, nil
	}
	return files.ReadFile("image/" + name)
}
