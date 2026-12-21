package agent

import (
	"errors"
	"os"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/settings"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/strictjson"
)

// settingsFile is /etc/bulwark/settings.json, the settings in effect.
type settingsFile struct {
	Schema            int `json:"schema"`
	settings.Settings `json:",inline"`
}

// LoadSettings reads the authoritative settings, or the defaults when the
// file does not exist yet.
func LoadSettings(p layout.Paths) (settings.Settings, error) {
	b, err := layout.ReadRootFile(p.SettingsFile(), 16<<10)
	if errors.Is(err, os.ErrNotExist) {
		return settings.Default(), nil
	}
	if err != nil {
		return settings.Settings{}, err
	}
	var f settingsFile
	if err := strictjson.Unmarshal(b, &f); err != nil {
		return settings.Settings{}, err
	}
	if f.Schema != 1 {
		return settings.Settings{}, errors.New("settings.json: unsupported schema")
	}
	if err := f.Settings.Validate(); err != nil {
		return settings.Settings{}, err
	}
	return f.Settings, nil
}

// SaveSettings writes the authoritative settings.
func SaveSettings(p layout.Paths, s settings.Settings) error {
	if err := os.MkdirAll(p.EtcDir(), 0o755); err != nil {
		return err
	}
	return control.WriteJSON(p.SettingsFile(), settingsFile{Schema: 1, Settings: s}, 0o644)
}
