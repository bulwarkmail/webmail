'use client';

import type { ReactNode } from 'react';
import { X } from '@/components/icons';
import { cn } from '@/lib/cn';

/**
 * The row of filter chips above a folder's list: the team mailbox filters
 * and the filters plugins offer (api.ui.setListFilters) are drawn alike.
 * On a phone the row scrolls sideways instead of wrapping.
 */
export function ListFilterRow({ label, testId, className, children }: {
  label: string;
  testId: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      data-testid={testId}
      className={cn('flex items-center gap-2 overflow-x-auto border-b border-border px-4 py-1.5 mobile-scroll-hidden', className)}
    >
      {children}
    </div>
  );
}

/**
 * One filter: its label, pressed while on, with a cross that says a click
 * takes it off again. `title` is the tooltip.
 */
export function ListFilterChip({ label, pressed, onClick, title, data }: {
  label: string;
  pressed: boolean;
  onClick: () => void;
  title?: string;
  /** data-* attributes for tests and the rig (`{ 'data-team-filter': 'open' }`). */
  data?: Record<`data-${string}`, string>;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      title={title}
      onClick={onClick}
      {...data}
      className={cn(
        'inline-flex max-w-[12rem] shrink-0 items-center gap-1 rounded-full border px-3 py-1 text-xs font-medium transition-colors min-h-8',
        'focus-visible:outline-hidden',
        pressed ? 'border-primary bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:bg-muted hover:text-foreground',
      )}
    >
      <span className="truncate">{label}</span>
      {pressed && <X className="h-3 w-3 flex-shrink-0" aria-hidden="true" />}
    </button>
  );
}
