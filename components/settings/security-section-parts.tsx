'use client';

import { useId } from 'react';
import type { Lock } from '@/components/icons';
import { Loader2 } from '@/components/icons';
import { cn } from '@/lib/utils';

// Parts the sections of Settings > Security share.

/** The title line of a section on this page: its icon and name, which the settings search finds. */
export function SectionTitle({ icon: Icon, title, className, children }: { icon: typeof Lock; title: string; className?: string; children?: React.ReactNode }) {
  return (
    <div className={cn('flex items-center gap-2', className)}>
      <Icon className="w-4 h-4 text-muted-foreground" />
      <h4 data-search-label={title} className="text-sm font-medium text-foreground">{title}</h4>
      {children}
    </div>
  );
}

/** A section whose content is still loading. */
export function SectionLoading({ icon, title }: { icon: typeof Lock; title: string }) {
  return (
    <div className="space-y-2">
      <SectionTitle icon={icon} title={title} className="mb-2" />
      <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
    </div>
  );
}

/** Ids that tie a visible label to its field: labelFor("key"). */
export function useLabelIds() {
  const base = useId();
  return (key: string) => `${base}-${key}`;
}
