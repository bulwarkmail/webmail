import { render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { describe, expect, it } from 'vitest';
import { barLabelClasses, useBarLabelsFit } from '../composer-bar-labels';

// The composer's bottom bar shows its words while they fit on one row and
// falls back to the icons where they would push the tools onto a second row
// (German in a composer pane beside the list).

/** A bar whose items report the given tops, as a browser lays them out. */
function Bar({ tops }: { tops: number[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const fits = useBarLabelsFit(ref, true);
  return (
    <div>
      <div ref={ref} data-testid="tools" data-fits={String(fits)}>
        {tops.map((top, i) => (
          <span
            key={i}
            ref={(el) => {
              if (!el) return;
              Object.defineProperty(el, 'offsetTop', { configurable: true, get: () => top });
              el.getClientRects = () => [{}] as unknown as DOMRectList;
            }}
          />
        ))}
      </div>
    </div>
  );
}

describe('composer bar labels', () => {
  it('keeps the words while the tools sit on one row', () => {
    render(<Bar tops={[0, 0, 0, 0]} />);
    expect(screen.getByTestId('tools').dataset.fits).toBe('true');
  });

  it('drops the words when the tools wrap onto a second row', () => {
    render(<Bar tops={[0, 0, 0, 40]} />);
    expect(screen.getByTestId('tools').dataset.fits).toBe('false');
  });

  it('shows the words, icons only or the docked reply classes', () => {
    expect(barLabelClasses(false, true).label).toBe('inline');
    expect(barLabelClasses(false, false).label).toBe('hidden');
    expect(barLabelClasses(true, true).label).toContain('@[64rem]/composer-bar:inline');
  });
});
