"use client";

import { useEffect, useState, type ReactNode } from 'react';
import type { TablerIcon } from '@tabler/icons-react';
import { useSettingsStore } from '@/stores/settings-store';
import { FilledIconsContext } from './icon-style';

/** Hands the filled icons to everything below it while the theme asks for them. They load with the first such theme. */
export function IconStyleProvider({ children }: { children: ReactNode }) {
  const filled = useSettingsStore((s) => s.iconStyle === 'filled');
  const [icons, setIcons] = useState<Record<string, TablerIcon> | null>(null);
  useEffect(() => {
    if (!filled || icons) return;
    let gone = false;
    import('./filled')
      .then(({ FILLED_ICONS }) => { if (!gone) setIcons(FILLED_ICONS); })
      // Offline or a new deployment: the outlines stay.
      .catch(() => {});
    return () => { gone = true; };
  }, [filled, icons]);
  return <FilledIconsContext value={filled ? icons : null}>{children}</FilledIconsContext>;
}
