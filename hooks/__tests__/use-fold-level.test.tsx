import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRef } from 'react';
import { useFoldLevel } from '../use-fold-level';

// A row whose tools need 300, then 200, then 100; what the browser would measure is played here.
let room = 1000;
let resized: () => void = () => {};
const NEEDS = [300, 200, 100];

function Row({ content = 'a' }: { content?: string }) {
  const row = useRef<HTMLDivElement>(null);
  const tools = useRef<HTMLDivElement>(null);
  const level = useFoldLevel(row, tools, 2, content);
  return <div ref={row}><div ref={tools}><button data-level={level}>{level}</button></div></div>;
}

const resizeTo = (width: number) => act(() => { room = width; resized(); });
const level = () => screen.getByRole('button').textContent;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { resized = callback; } observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => room);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = NEEDS[Number(this.dataset.level ?? 0)];
    return { left: 0, right: width, width } as DOMRect;
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('useFoldLevel', () => {
  it('folds step by step until the tools fit, and no further than the last step', () => {
    room = 250;
    render(<Row />);
    expect(level()).toBe('1');
    resizeTo(50);
    expect(level()).toBe('2');
  });

  it('unfolds only above the width it was too wide at', () => {
    room = 250;
    render(<Row />);
    resizeTo(250);
    expect(level()).toBe('1');
    resizeTo(400);
    expect(level()).toBe('0');
  });

  it('starts over when there is something else in the row', () => {
    room = 250;
    const { rerender } = render(<Row />);
    NEEDS[0] = 200;
    rerender(<Row content="b" />);
    NEEDS[0] = 300;
    expect(level()).toBe('0');
  });
});
