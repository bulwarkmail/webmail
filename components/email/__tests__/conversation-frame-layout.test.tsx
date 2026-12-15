// A conversation message's frame had a document of its own, short of the
// reader's: a mail that set height:100% on its wrapper was clipped to a
// sliver, Word mail kept its oversized paragraph gaps, and a mail's own
// dark styles followed the operating system instead of the app's theme.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => ({ enabled: false }), canWopiOpen: () => false }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', NoopResizeObserver);

const { ConversationEmailBody } = await import('../thread-conversation-view');
const { useThemeStore } = await import('@/stores/theme-store');

function srcdocOf(html: string) {
  const email = {
    id: 'e1', threadId: 't1', mailboxIds: { a: true }, keywords: { $seen: true },
    from: [{ name: 'Sender', email: 'sender@t.example' }], to: [{ email: 'me@example.org' }],
    subject: 's', receivedAt: '2026-09-26T10:00:00Z', size: 1, preview: 'hi', hasAttachment: false,
    htmlBody: [{ partId: '1', type: 'text/html' }], textBody: [], attachments: [],
    bodyValues: { '1': { value: html } },
  };
  const { container } = render(<ConversationEmailBody email={email as never} allowExternal={false} onAllowExternal={() => {}} />);
  const iframe = container.querySelector('iframe')!;
  return { iframe, srcdoc: iframe.getAttribute('srcdoc') ?? '' };
}

const { resolvedTheme, activeThemeId } = useThemeStore.getState();
afterEach(() => useThemeStore.setState({ resolvedTheme, activeThemeId }));

describe('conversation message frame layout', () => {
  it('lets a height:100% wrapper grow to its content', () => {
    const { srcdoc } = srcdocOf('<div style="height:100%"><p>a long mail</p></div>');
    expect(srcdoc).toContain('[style*="height:100%"], [style*="height: 100%"] { height: auto !important; }');
    // After the mail's own <style>, so a height:100% there can't win.
    expect(srcdoc).toMatch(/<style>html,body\{height:auto!important[^<]*<\/style>(<style>[^<]*<\/style>)?<\/body>/);
  });

  it('tightens the paragraph spacing of Word mail', () => {
    const { srcdoc } = srcdocOf('<div class="WordSection1"><p class="MsoNormal">Hi</p></div>');
    expect(srcdoc).toContain('p.MsoNormal, li.MsoNormal, div.MsoNormal { margin: 0 0 6px; }');
  });

  it('applies a mail\'s own dark styles by the app\'s theme', () => {
    const mail = '<style>@media (prefers-color-scheme: dark) { body { background: #000 } }</style><p>hi</p>';
    useThemeStore.setState({ resolvedTheme: 'light' });
    const light = srcdocOf(mail);
    expect(light.srcdoc).not.toContain('prefers-color-scheme');
    expect(light.iframe.style.colorScheme).toBe('light');

    useThemeStore.setState({ resolvedTheme: 'dark' });
    const dark = srcdocOf(mail);
    expect(dark.srcdoc).toContain('@media (min-width: 0px) { body { background: #000 } }');
    expect(dark.srcdoc).toContain('style="color-scheme: dark;"');
    expect(dark.iframe.style.colorScheme).toBe('dark');
  });
});
