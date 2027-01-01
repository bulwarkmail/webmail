import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { useSettingsStore } from '@/stores/settings-store';
import { ROW_ITEM_ATTR, useFirstRowLimit } from '@/hooks/use-first-row-limit';

vi.mock('@/hooks/use-email-drag', () => ({ useEmailDrag: () => ({ dragHandlers: {}, isDragging: false }) }));
vi.mock('@/stores/auth-store', () => {
  const state = { identities: [], username: null, client: null, activeAccountId: null };
  const hook = (selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state);
  hook.getState = () => state;
  hook.subscribe = () => () => {};
  return { useAuthStore: hook };
});

const { ThreadListItem } = await import('../thread-list-item');
const { groupEmailsByThread } = await import('@/lib/thread-utils');

class ControllableResizeObserver {
  static instances: ControllableResizeObserver[] = [];
  observed = new Set<Element>();
  constructor(private cb: ResizeObserverCallback) {
    ControllableResizeObserver.instances.push(this);
  }
  observe(target: Element) { this.observed.add(target); }
  unobserve(target: Element) { this.observed.delete(target); }
  disconnect() { this.observed.clear(); }
  trigger(width = 400) {
    if (this.observed.size === 0) return;
    const entries = [...this.observed].map((target) => ({
      target,
      contentRect: { width, height: 24, top: 0, left: 0, bottom: 24, right: width, x: 0, y: 0, toJSON() {} },
    })) as unknown as ResizeObserverEntry[];
    this.cb(entries, this as unknown as ResizeObserver);
  }
  static flushAll(width = 400) {
    for (const inst of [...ControllableResizeObserver.instances]) inst.trigger(width);
  }
  static reset() {
    ControllableResizeObserver.instances = [];
  }
}

const mail = (id: string) => ({
  id, threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true }, size: 1,
  receivedAt: '2026-01-15T10:00:00Z', subject: 'Parcel on its way', preview: 'We picked up your parcel',
  from: [{ name: 'Courier', email: 'courier@example.com' }],
}) as unknown as Email;

const initial = useSettingsStore.getState();

beforeEach(() => {
  ControllableResizeObserver.reset();
  vi.stubGlobal('ResizeObserver', ControllableResizeObserver);
  useSettingsStore.setState({
    interfaceLayout: 'default', mailLayout: 'split', density: 'regular', showPreview: true,
    hoverActions: ['delete', 'archive'], hoverActionsMode: 'inline', cardLines: 0, listColumns: false,
  } as never);
});

afterEach(() => {
  useSettingsStore.setState(initial, true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('hovering a message row forces no layout (#2742)', () => {
  it('defers hover-strip layout reads out of commit and batches reads before writes', () => {
    const ops: Array<'read' | 'write'> = [];
    const boxOf = (el: HTMLElement) => {
      if (el.dataset.rowLine === undefined || el.dataset.rowLine === 'chips') return undefined;
      return el.tagName === 'P' ? { top: 48, height: 20 } : { top: 24, height: 20 };
    };
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      ops.push('read');
      return boxOf(this)?.height ?? 0;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
      ops.push('read');
      return boxOf(this)?.top ?? 0;
    });
    let stripWidthRead = false;
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      ops.push('read');
      if (this.hasAttribute('data-hover-strip')) {
        stripWidthRead = true;
        return 132;
      }
      return 0;
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      ops.push('read');
      const box = boxOf(this);
      return new DOMRect(0, box?.top ?? 0, 0, box?.height ?? 0);
    });

    const [thread] = groupEmailsByThread([mail('a')]);
    const { container } = render(
      <ThreadListItem thread={thread} isExpanded={false} onToggleExpand={() => {}} onEmailSelect={() => {}} onDelete={() => {}} />,
    );
    const row = container.querySelector('[data-menu-row]') as HTMLElement;

    // Hovering reads row line positions while layout is clean (before commit)
    // and paints the strip in its final position on the first render without
    // reading the strip's layout synchronously during commit.
    ops.length = 0;
    stripWidthRead = false;
    fireEvent.pointerOver(row);
    const strip = screen.getByTestId('hover-action-delete').closest('[data-hover-strip]') as HTMLElement;
    expect(strip.style.top).toBe('48px');
    expect(strip.style.height).toBe('20px');
    expect(stripWidthRead).toBe(false);

    const origSetProp = CSSStyleDeclaration.prototype.setProperty;
    vi.spyOn(CSSStyleDeclaration.prototype, 'setProperty').mockImplementation(function (this: CSSStyleDeclaration, ...args) {
      ops.push('write');
      return origSetProp.apply(this, args);
    });
    const origSetAttr = Element.prototype.setAttribute;
    vi.spyOn(Element.prototype, 'setAttribute').mockImplementation(function (this: Element, ...args) {
      ops.push('write');
      return origSetAttr.apply(this, args);
    });
    const origTop = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, 'top');
    const origHeight = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, 'height');
    if (origTop?.set) {
      vi.spyOn(CSSStyleDeclaration.prototype, 'top', 'set').mockImplementation(function (this: CSSStyleDeclaration, v: string) {
        ops.push('write');
        origTop.set!.call(this, v);
      });
    }
    if (origHeight?.set) {
      vi.spyOn(CSSStyleDeclaration.prototype, 'height', 'set').mockImplementation(function (this: CSSStyleDeclaration, v: string) {
        ops.push('write');
        origHeight.set!.call(this, v);
      });
    }

    // First observer delivery: every read finishes before any write, and top/height need no rewrite.
    ops.length = 0;
    ControllableResizeObserver.flushAll();
    const firstWrite = ops.indexOf('write');
    const lastRead = ops.lastIndexOf('read');
    expect(firstWrite).toBeGreaterThan(-1);
    expect(lastRead).toBeLessThan(firstWrite);
    expect(strip.style.top).toBe('48px');
    expect(strip.style.height).toBe('20px');

    // Repeated observer delivery with unchanged geometry writes nothing.
    ops.length = 0;
    ControllableResizeObserver.flushAll();
    expect(ops.filter((op) => op === 'write')).toHaveLength(0);
  });

  it('skips layout reads in useFirstRowLimit for two or fewer items', () => {
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 10, 100, 32));
    function Row({ count }: { count: number }) {
      const { ref } = useFirstRowLimit<HTMLDivElement>(count, true);
      return (
        <div ref={ref}>
          {Array.from({ length: count }, (_, i) => <span key={i} {...{ [ROW_ITEM_ATTR]: '' }}>item {i}</span>)}
        </div>
      );
    }

    const small = render(<Row count={2} />);
    act(() => ControllableResizeObserver.flushAll(500));
    expect(rectSpy).not.toHaveBeenCalled();
    small.unmount();

    render(<Row count={5} />);
    expect(rectSpy).toHaveBeenCalled();
  });
});
