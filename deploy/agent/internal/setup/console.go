package setup

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/unix"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/plain"
)

// Console asks on every console of the machine at once (the screen's tty1
// and the serial port): questions go to all of them, the first answer
// from any of them counts.
type Console struct {
	mu    sync.Mutex
	ttys  []*os.File
	names []string
	lines chan consoleLine
	// Interrupt is checked while a question waits; when it returns true
	// the question returns ErrInterrupted (firstboot.json appeared).
	Interrupt func() bool
	// Log gets every line written, for the journal.
	Log io.Writer
}

type consoleLine struct {
	tty  int
	text string
	err  error
}

// ErrInterrupted ends a question when Interrupt reports true.
var ErrInterrupted = errors.New("interrupted")

// ActiveConsoles lists the kernel's consoles as device names: tty0 (the
// screen's current virtual terminal) becomes tty1.
func ActiveConsoles() []string {
	b, err := os.ReadFile("/sys/class/tty/console/active")
	if err != nil {
		return []string{"tty1"}
	}
	var out []string
	seen := map[string]bool{}
	for _, n := range strings.Fields(string(b)) {
		if n == "tty0" || n == "console" {
			n = "tty1"
		}
		if !seen[n] {
			seen[n] = true
			out = append(out, n)
		}
	}
	if len(out) == 0 {
		out = []string{"tty1"}
	}
	return out
}

// OpenConsoles opens the named terminals in /dev. Ones that can't be
// opened (a serial port the hypervisor does not have) are left out.
func OpenConsoles(names []string, log io.Writer) *Console {
	c := &Console{lines: make(chan consoleLine, 16), Log: log}
	for _, n := range names {
		f, err := openTTY("/dev/" + n)
		if err != nil {
			fmt.Fprintf(log, "console %s: %v\n", n, err)
			continue
		}
		i := len(c.ttys)
		c.ttys = append(c.ttys, f)
		c.names = append(c.names, n)
		go func() {
			r := bufio.NewReader(f)
			for {
				s, err := r.ReadString('\n')
				c.lines <- consoleLine{tty: i, text: s, err: err}
				if err != nil {
					return
				}
			}
		}()
	}
	return c
}

// openTTY opens a terminal without making it the controlling one, in
// canonical mode with echo, and without waiting for a serial line's
// carrier.
func openTTY(path string) (*os.File, error) {
	fd, err := unix.Open(path, unix.O_RDWR|unix.O_NOCTTY|unix.O_NONBLOCK|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, err
	}
	t, err := unix.IoctlGetTermios(fd, unix.TCGETS)
	if err != nil {
		unix.Close(fd)
		return nil, err
	}
	t.Iflag |= unix.ICRNL
	t.Iflag &^= unix.IGNCR | unix.INLCR
	t.Oflag |= unix.OPOST | unix.ONLCR
	t.Lflag |= unix.ICANON | unix.ECHO | unix.ECHOE | unix.ECHOK
	t.Cflag |= unix.CLOCAL | unix.CREAD
	t.Cflag &^= unix.CRTSCTS
	if err := unix.IoctlSetTermios(fd, unix.TCSETS, t); err != nil {
		unix.Close(fd)
		return nil, err
	}
	if err := unix.SetNonblock(fd, false); err != nil {
		unix.Close(fd)
		return nil, err
	}
	return os.NewFile(uintptr(fd), path), nil
}

// Usable reports whether any console could be opened.
func (c *Console) Usable() bool { return len(c.ttys) > 0 }

// Write writes to every console and the log, without the terminal codes
// that a command's output may hold.
func (c *Console) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	n := len(p)
	p = []byte(plain.Lines(string(p)))
	// A terminal wants \r\n; ONLCR does that, the log gets p as it is.
	for _, t := range c.ttys {
		t.Write(p)
	}
	if c.Log != nil {
		c.Log.Write(p)
	}
	return n, nil
}

// Private writes text to every console and instead to the log, which more
// people can read.
func (c *Console) Private(text, instead string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, t := range c.ttys {
		io.WriteString(t, text)
	}
	if c.Log != nil {
		io.WriteString(c.Log, instead)
	}
}

// Printf writes a formatted line to every console.
func (c *Console) Printf(format string, a ...any) { fmt.Fprintf(c, format, a...) }

func (c *Console) drain() {
	for {
		select {
		case <-c.lines:
		default:
			return
		}
	}
}

// Ask asks a question and waits for an answer; an empty answer gives def.
// It implements Asker.
func (c *Console) Ask(question, def string) (string, error) {
	v, _, err := c.AskTimeout(context.Background(), question, def, 0)
	return v, err
}

// AskTimeout is Ask that gives up after d (0: never) and returns def with
// timedOut set.
func (c *Console) AskTimeout(ctx context.Context, question, def string, d time.Duration) (answer string, timedOut bool, err error) {
	if !c.Usable() {
		return "", false, errors.New("no console to ask on")
	}
	c.drain()
	if def != "" {
		c.Printf("%s [%s]: ", question, def)
	} else {
		c.Printf("%s: ", question)
	}
	var timeout <-chan time.Time
	if d > 0 {
		t := time.NewTimer(d)
		defer t.Stop()
		timeout = t.C
	}
	tick := time.NewTicker(2 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			c.Printf("\n")
			return "", false, ctx.Err()
		case <-timeout:
			c.Printf("\n")
			return def, true, nil
		case <-tick.C:
			if c.Interrupt != nil && c.Interrupt() {
				c.Printf("\n")
				return "", false, ErrInterrupted
			}
		case l := <-c.lines:
			if l.err != nil && l.text == "" {
				// That console is gone (EOF); the others still ask.
				continue
			}
			v := strings.TrimSpace(l.text)
			if c.Log != nil {
				fmt.Fprintf(c.Log, "(answered on %s)\n", c.names[l.tty])
			}
			// The other consoles did not see the answer.
			c.mu.Lock()
			for i, t := range c.ttys {
				if i != l.tty {
					fmt.Fprintf(t, "%s\n", v)
				}
			}
			c.mu.Unlock()
			if v == "" {
				return def, false, nil
			}
			return v, false, nil
		}
	}
}

// AskSecret asks without echo, until ctx ends.
func (c *Console) AskSecret(ctx context.Context, question string) (string, error) {
	var saved []*unix.Termios
	for _, t := range c.ttys {
		tm, err := unix.IoctlGetTermios(int(t.Fd()), unix.TCGETS)
		if err != nil {
			saved = append(saved, nil)
			continue
		}
		cp := *tm
		saved = append(saved, &cp)
		tm.Lflag &^= unix.ECHO
		unix.IoctlSetTermios(int(t.Fd()), unix.TCSETS, tm)
	}
	defer func() {
		for i, t := range c.ttys {
			if saved[i] != nil {
				unix.IoctlSetTermios(int(t.Fd()), unix.TCSETS, saved[i])
			}
		}
	}()
	c.drain()
	c.Printf("%s: ", question)
	for {
		select {
		case <-ctx.Done():
			c.Printf("\n")
			return "", ctx.Err()
		case l := <-c.lines:
			if l.err != nil && l.text == "" {
				continue
			}
			c.Printf("\n")
			return strings.TrimRight(l.text, "\r\n"), nil
		}
	}
}

// Close closes the consoles.
func (c *Console) Close() {
	for _, t := range c.ttys {
		t.Close()
	}
}
