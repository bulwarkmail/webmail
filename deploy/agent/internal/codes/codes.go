// Package codes is the closed list of reason and error codes the agent
// reports in control/out/status.json, history.json and the CLI's JSON. The
// console maps each code to text, so codes are never renamed or reused.
package codes

// Code is one entry of the list below.
type Code string

const (
	// Shared files (settingsError, requestError).
	InvalidFile  Code = "invalid-file"  // the file is not a regular file, too large, not JSON or breaks the schema
	WrongOwner   Code = "wrong-owner"   // the file belongs to someone other than the container user or root
	Symlink      Code = "symlink"       // the file is a symbolic link
	InvalidValue Code = "invalid-value" // a value is out of range (window, time zone, seq 0)
	StaleRequest Code = "stale-request" // the request's "at" is older than 10 minutes or more than 2 minutes ahead
	Busy         Code = "busy"          // another run is in progress
	RateLimited  Code = "rate-limited"  // more than 6 update/rollback/restart/reboot requests in an hour, or checks too often
	NotInstalled Code = "not-installed" // there is no running webmail to act on yet

	// Runs (last.reason) and CLI errors.
	NotReady                 Code = "not-ready"                  // the new container did not answer /api/ready with 200 for 10 s within 3 minutes
	ConfigUnreadable         Code = "config-unreadable"          // the new container said on /api/ready that it can't read the admin config
	DiedAfterSwitch          Code = "died-after-switch"          // the new container stopped or stopped being ready within 5 minutes after the switch
	StartFailed              Code = "start-failed"               // Docker could not create or start the container
	PullFailed               Code = "pull-failed"                // the image could not be resolved or pulled from the registry
	AttestationFailed        Code = "attestation-failed"         // the image's build provenance does not verify or names another signer
	OlderBuild               Code = "older-build"                // the beta build was signed before the running one and is only installed with --force
	AttestationUnavailable   Code = "attestation-unavailable"    // the attestation or the Sigstore trust root could not be fetched
	BackupFailed             Code = "backup-failed"              // the data volumes could not be backed up
	RestoreFailed            Code = "restore-failed"             // a backup could not be written back into the volumes
	DiskFull                 Code = "disk-full"                  // not enough free space for the backup or the image
	ProxyFailed              Code = "proxy-failed"               // Caddy could not be reloaded or did not route to the new container
	Held                     Code = "held"                       // the version server holds this version back
	Skipped                  Code = "skipped"                    // the version failed before and is only retried with --force
	NoUpdate                 Code = "no-update"                  // no newer version is available
	UnknownVersion           Code = "unknown-version"            // the version server does not offer the requested version
	NoPrevious               Code = "no-previous"                // there is no previous version to roll back to
	NoBackup                 Code = "no-backup"                  // the backup does not exist or does not match this install
	VersionServerUnreachable Code = "version-server-unreachable" // the version server could not be reached
	VersionServerInvalid     Code = "version-server-invalid"     // the version server answered with something that fails validation
	Interrupted              Code = "interrupted"                // the agent stopped during the run; it finished or undid the run at the next start
	DockerFailed             Code = "docker-failed"              // a Docker command failed
	SelfCheckFailed          Code = "selfcheck-failed"           // the downloaded agent failed `bulwark selfcheck`
	DownloadFailed           Code = "download-failed"            // the agent release asset could not be downloaded
	HeartbeatMissing         Code = "heartbeat-missing"          // the new agent wrote no heartbeat within 2 minutes; the old one is back
	RebootFailed             Code = "reboot-failed"              // `systemctl reboot` failed
	Internal                 Code = "internal"                   // an unexpected error; the run log has the details
)

// All lists every code with its meaning, for `bulwark codes` and tests.
var All = []struct {
	Code    Code
	Meaning string
}{
	{InvalidFile, "the file is not a regular file, too large, not JSON or breaks the schema"},
	{WrongOwner, "the file belongs to someone other than the container user or root"},
	{Symlink, "the file is a symbolic link"},
	{InvalidValue, "a value is out of range (window, time zone, seq 0)"},
	{StaleRequest, "the request's time is older than 10 minutes or more than 2 minutes ahead"},
	{Busy, "another run is in progress"},
	{RateLimited, "too many requests: more than 6 update, rollback, restart or reboot requests in an hour, or more than one check a minute"},
	{NotInstalled, "there is no running webmail to act on yet"},
	{NotReady, "the new container did not stay ready for 10 seconds within 3 minutes"},
	{ConfigUnreadable, "the new version could not read the admin configuration in the data volumes"},
	{DiedAfterSwitch, "the new container stopped or stopped being ready within 5 minutes after the switch"},
	{StartFailed, "Docker could not create or start the container"},
	{PullFailed, "the image could not be resolved or pulled from the registry"},
	{AttestationFailed, "the image's build provenance does not verify or names another signer"},
	{OlderBuild, "the beta build is older than the running one and is only installed with --force"},
	{AttestationUnavailable, "the attestation or the Sigstore trust root could not be fetched"},
	{BackupFailed, "the data volumes could not be backed up"},
	{RestoreFailed, "a backup could not be written back into the volumes"},
	{DiskFull, "not enough free disk space for the backup or the image"},
	{ProxyFailed, "Caddy could not be reloaded or did not route to the new container"},
	{Held, "the version server holds this version back"},
	{Skipped, "the version failed before and is only retried with --force"},
	{NoUpdate, "no newer version is available"},
	{UnknownVersion, "the version server does not offer the requested version"},
	{NoPrevious, "there is no previous version to roll back to"},
	{NoBackup, "the backup does not exist or does not match this install"},
	{VersionServerUnreachable, "the version server could not be reached"},
	{VersionServerInvalid, "the version server's answer failed validation"},
	{Interrupted, "the agent stopped during the run and finished or undid it at the next start"},
	{DockerFailed, "a Docker command failed"},
	{SelfCheckFailed, "the downloaded agent failed its self-check"},
	{DownloadFailed, "the agent release could not be downloaded"},
	{HeartbeatMissing, "the new agent wrote no heartbeat within 2 minutes, the old one is back"},
	{RebootFailed, "the reboot command failed"},
	{Internal, "an unexpected error, the run log has the details"},
}

// Meaning is a code's text in All, or "" for one that isn't there.
func Meaning(c Code) string {
	for _, e := range All {
		if e.Code == c {
			return e.Meaning
		}
	}
	return ""
}

// Error is an error that carries a code.
type Error struct {
	Code Code
	Err  error
}

func (e *Error) Error() string {
	if e.Err == nil {
		return string(e.Code)
	}
	return string(e.Code) + ": " + e.Err.Error()
}

func (e *Error) Unwrap() error { return e.Err }

// Wrap attaches a code to err.
func Wrap(c Code, err error) error { return &Error{Code: c, Err: err} }

// Of returns the code err carries, or Internal.
func Of(err error) Code {
	for err != nil {
		if e, ok := err.(*Error); ok {
			return e.Code
		}
		u, ok := err.(interface{ Unwrap() error })
		if !ok {
			return Internal
		}
		err = u.Unwrap()
	}
	return Internal
}
