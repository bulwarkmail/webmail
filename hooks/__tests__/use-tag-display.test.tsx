import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMeasuredTagDisplay } from '@/hooks/use-tag-display';

// The tag row of an open message: gone while a message has no tags, and a new
// element for the next one that has some.

const watched = new Map<Element, (width: number) => void>();

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    private elements: Element[] = [];
    constructor(private onChange: ResizeObserverCallback) {}
    observe(element: Element) {
      this.elements.push(element);
      watched.set(element, (width) => this.onChange([{ contentRect: { width } } as ResizeObserverEntry], this as unknown as ResizeObserver));
    }
    unobserve() {}
    disconnect() { for (const element of this.elements) watched.delete(element); }
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  watched.clear();
});

function Header({ tags }: { tags: string[] }) {
  const [ref, { variant }] = useMeasuredTagDisplay();
  return tags.length > 0 ? <div ref={ref} data-testid="tags">{variant}</div> : null;
}

const resize = (width: number) => act(() => watched.get(screen.getByTestId('tags'))?.(width));

describe('the tags of an open message', () => {
  it('are named again on the next tagged message after one without tags', () => {
    const { rerender } = render(<Header tags={['work']} />);
    resize(0); // hidden behind Settings
    expect(screen.getByTestId('tags').textContent).toBe('dot');

    rerender(<Header tags={[]} />);
    expect(watched.size).toBe(0);
    rerender(<Header tags={['finance']} />);
    resize(700);
    expect(screen.getByTestId('tags').textContent).toBe('badge');
  });
});
