package agent

import (
	"context"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/engine"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/settings"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/state"
)

func (a *Agent) hasMailProxy() bool { return a.Install != nil && a.Install.MailProxy }

// checkMailProxy looks for a newer mail proxy. The registry's tag of the
// proxy's major version says which one is the newest; the signature is checked
// before anything of it runs.
func (a *Agent) checkMailProxy(ctx context.Context) {
	p := a.State.Get().MailProxy
	if !a.hasMailProxy() || p == nil || p.Current == nil {
		return
	}
	cctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	img, err := a.Engine.NewestProxy(cctx)
	if err != nil {
		a.logf("mail proxy check: %v", err)
		return
	}
	a.mu.Lock()
	a.proxyNewest = img
	a.mu.Unlock()
}

// mailProxyUpdate is the version the mail proxy should go to, or nil.
func (a *Agent) mailProxyUpdate() *state.Image {
	if !a.hasMailProxy() {
		return nil
	}
	a.mu.Lock()
	img := a.proxyNewest
	a.mu.Unlock()
	if !engine.ProxyUpdate(a.State.Get().MailProxy, img) {
		return nil
	}
	return &img
}

// planMailProxy updates the mail proxy in the maintenance window, after the
// webmail's own update. The channel "off" switches it off too.
func (a *Agent) planMailProxy() {
	img := a.mailProxyUpdate()
	if img == nil || !a.idle() || a.State.Get().Journal != nil {
		return
	}
	s, now := a.Settings(), a.now()
	if s.Channel == settings.ChannelOff || !s.Window.Contains(now, s.Location()) {
		return
	}
	if last := a.State.Get().MailProxy.Last; last != nil && last.Result != control.ResultOK && now.Before(last.FinishedAt.Add(updateRetry)) {
		return
	}
	a.logf("starting the planned update of the mail proxy to %s", img.Version)
	a.enqueue(&job{action: engine.RunProxyUpdate, auto: true, proxy: img})
}

// mailProxyStatus is the mail proxy in status.json, nil without one.
func (a *Agent) mailProxyStatus() *control.MailProxy {
	if !a.hasMailProxy() {
		return nil
	}
	out := &control.MailProxy{}
	p := a.State.Get().MailProxy
	if p == nil || p.Current == nil {
		return out
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	out.Version, out.Digest, out.Since = p.Current.Version, p.Current.Digest, p.Since
	out.Healthy = a.Engine.ProxyHealthy(ctx)
	out.Skipped, out.Last = p.Skipped, p.Last
	if p.Previous != nil {
		out.Previous = p.Previous.Version
	}
	if img := a.mailProxyUpdate(); img != nil {
		out.Available = img.Version
	}
	return out
}
