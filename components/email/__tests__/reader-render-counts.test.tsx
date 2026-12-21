import { render, act, fireEvent, screen } from '@testing-library/react';
import { Profiler } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { useSettingsStore } from '@/stores/settings-store';
import { writeFileSync } from 'node:fs';

// What the reader costs on its hot paths, counted as CI's performance guard
// counts it (scripts/perf-guard/perf-guard.spec.ts): React commits, and
// renders of function, class, forwardRef and memo components, a component
// counted when its render function ran in the commit. The reader is most of
// the "open" budget, so moving its markup into components of their own
// (one more render each, every time the reader renders) shows here.

const device = vi.hoisted(() => ({ isMobile: false }));
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: device.isMobile, isTablet: false, isDesktop: !device.isMobile, isCompact: false }),
  useMediaQuery: () => false,
}));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', NoopResizeObserver);

const { EmailViewer } = await import('../email-viewer');

const mailboxes = [
  { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
  { id: 'archive', name: 'Archive', role: 'archive', parentId: null, myRights: { mayAddItems: true } },
] as unknown as Mailbox[];

const row = (id: string) => ({
  id, blobId: `b-${id}`, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: { $seen: true },
  from: [{ name: 'Alice', email: 'alice@example.com' }], to: [{ name: 'Bob', email: 'bob@example.com' }],
  subject: `Subject ${id}`, receivedAt: '2026-01-01T00:00:00Z', preview: 'Hello', hasAttachment: false, size: 100,
}) as unknown as Email;
const full = (id: string, html = `<p>Body of ${id}</p>`) => ({
  ...row(id),
  textBody: [{ partId: '1', type: 'text/html' }], htmlBody: [{ partId: '1', type: 'text/html' }], attachments: [],
  bodyValues: { '1': { value: html } },
}) as unknown as Email;

type Fiber = { tag: number; flags: number; alternate: Fiber | null; child: Fiber | null; sibling: Fiber | null };
// Function, class, forwardRef, memo and simple-memo components.
const COUNTED = new Set([0, 1, 11, 14, 15]);

/** Counts commits of the reader's tree and the component renders in each, as the guard does. */
function counter() {
  const stats = { commits: 0, renders: 0 };
  let container: HTMLElement | null = null;
  const walk = (fiber: Fiber | null) => {
    for (let f = fiber; f; f = f.sibling) {
      const prev = f.alternate;
      if (COUNTED.has(f.tag) && (prev === null || (f.flags & 1) === 1)) stats.renders++;
      if (f.child && (prev === null || f.child !== prev.child)) walk(f.child);
    }
  };
  const onRender = () => {
    stats.commits++;
    if (!container) return;
    const key = Object.keys(container).find((k) => k.startsWith('__reactContainer$'));
    const hostRoot = key ? (container as unknown as Record<string, { stateNode: { current: Fiber } }>)[key] : null;
    if (hostRoot) walk(hostRoot.stateNode.current.child);
  };
  return {
    stats,
    onRender,
    attach: (el: HTMLElement) => { container = el; },
    reset: () => { stats.commits = 0; stats.renders = 0; },
  };
}

// Fake timers, frames included: each step runs everything that was due in its
// 30 ms, whatever the machine's load. On real timers a frame the reader asked
// for while mounting could still be pending when the step being counted began.
const settle = () => act(() => vi.advanceTimersByTimeAsync(30));

function mount() {
  const c = counter();
  const pane = (email: Email | null, isLoading = false) => (
    <Profiler id="reader" onRender={c.onRender}>
      <EmailViewer
        email={email}
        isLoading={isLoading}
        mailboxes={mailboxes}
        selectedMailbox="inbox"
        currentMailboxRole="inbox"
        onReply={() => {}}
        onReplyAll={() => {}}
        onForward={() => {}}
        onDelete={() => {}}
        onArchive={() => {}}
        onMoveToMailbox={() => {}}
        onNavigateNext={() => {}}
        onNavigatePrev={() => {}}
      />
    </Profiler>
  );
  return { c, pane };
}

const measured: Record<string, { commits: number; renders: number }> = {};

beforeEach(() => {
  vi.useFakeTimers();
  clearAllHooks();
  device.isMobile = false;
  useSettingsStore.setState({ externalContentPolicy: 'ask', markAsReadDelay: -1 });
});

afterEach(() => {
  vi.useRealTimers();
  // READER_RENDER_COUNTS_OUT: a file to write the counts to, for comparing two versions of the reader.
  const out = process.env.READER_RENDER_COUNTS_OUT;
  if (out) writeFileSync(out, JSON.stringify(measured));
});

describe('reader commits and component renders', () => {
  it('opening a message from the empty reader', async () => {
    const { c, pane } = mount();
    const view = render(pane(null));
    c.attach(view.container);
    await settle();
    c.reset();
    view.rerender(pane(row('a'), true));
    await settle();
    view.rerender(pane(full('a')));
    await settle();
    measured.open = { ...c.stats };
    expect(c.stats.commits).toBeLessThanOrEqual(4);
    expect(c.stats.renders).toBeLessThanOrEqual(219);
  });

  it('switching to another message', async () => {
    const { c, pane } = mount();
    const view = render(pane(full('a')));
    c.attach(view.container);
    await settle();
    c.reset();
    view.rerender(pane(row('b'), true));
    await settle();
    view.rerender(pane(full('b')));
    await settle();
    measured.switch = { ...c.stats };
    expect(c.stats.commits).toBeLessThanOrEqual(3);
    expect(c.stats.renders).toBeLessThanOrEqual(219);
  });

  it('loading the remote content of a message', async () => {
    const { c, pane } = mount();
    const view = render(pane(full('r', '<p>Hi</p><img src="https://images.example.com/a.png" alt="">')));
    c.attach(view.container);
    await settle();
    const load = screen.getByRole('button', { name: /load_external_content/ });
    c.reset();
    fireEvent.click(load);
    await settle();
    measured.remote = { ...c.stats };
    expect(c.stats.commits).toBeLessThanOrEqual(2);
    // The reply box is in the page from the first render, so it draws along.
    expect(c.stats.renders).toBeLessThanOrEqual(75);
  });

  it('opening the phone action panel', async () => {
    device.isMobile = true;
    const { c, pane } = mount();
    const view = render(pane(full('p')));
    c.attach(view.container);
    await settle();
    const more = screen.getAllByRole('button', { name: 'more_actions' })[0];
    c.reset();
    fireEvent.click(more);
    await settle();
    measured.phonePanel = { ...c.stats };
    expect(c.stats.commits).toBeLessThanOrEqual(1);
    expect(c.stats.renders).toBeLessThanOrEqual(101);
  });
});
