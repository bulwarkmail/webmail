'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import { Loader2 } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { useBottomControls } from '@/hooks/use-bottom-controls';
import { useOwnsKeyboard } from '@/hooks/use-pane-context';
import { useAdminShell } from './shell-context';

interface AdminSaveBarProps {
  dirty: boolean;
  saving?: boolean;
  onSave: () => void;
  /** Drops the edits; without it the bar offers only Save. */
  onDiscard?: () => void;
  /** Defaults to "Save changes". */
  saveLabel?: string;
  /** What the save does, e.g. "Users get the change within 15 minutes". */
  note?: ReactNode;
}

/**
 * The one place a page saves from. It appears at the bottom of the panel
 * while something is unsaved (through the shell's portal host, so it sits
 * below the scrolling content and above the mobile rail) and takes Ctrl+S.
 * It registers as a bottom bar, so toasts sit above it instead of over its
 * buttons.
 */
export function AdminSaveBar({ dirty, saving = false, onSave, onDiscard, saveLabel, note }: AdminSaveBarProps) {
  const t = useTranslations('admin.common');
  const shell = useAdminShell();
  const host = shell?.saveBarHost ?? null;
  const refreshBadges = shell?.refreshBadges;
  const barRef = useBottomControls(dirty);
  const ownsKeyboard = useOwnsKeyboard();

  // A finished save can change what the sidebar says next to the page (a
  // JMAP server set, plugins turned on), so it reads its states again.
  const wasSaving = useRef(saving);
  useEffect(() => {
    if (wasSaving.current && !saving) refreshBadges?.();
    wasSaving.current = saving;
  }, [saving, refreshBadges]);

  useEffect(() => {
    if (!dirty || !ownsKeyboard) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (!saving) onSave();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dirty, saving, onSave, ownsKeyboard]);

  if (!dirty) return null;

  const bar = (
    <div
      ref={barRef}
      role="region"
      aria-label={t('unsaved_changes')}
      data-testid="admin-save-bar"
      // As tall as the foot of the list beside it (PageListPane).
      className="flex min-h-[calc(3.5rem+1px)] flex-col justify-center border-t border-border bg-background py-2"
    >
      <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-3 px-4 sm:px-6">
        <div className="min-w-0 text-sm">
          <span className="font-medium text-foreground">{t('unsaved_changes')}</span>
          {note && <span className="ms-3 text-muted-foreground">{note}</span>}
        </div>
        <div className="flex items-center gap-2">
          {onDiscard && (
            <Button type="button" variant="ghost" size="sm" onClick={onDiscard} disabled={saving}>
              {t('discard')}
            </Button>
          )}
          <Button type="button" size="sm" onClick={onSave} disabled={saving} className="gap-2">
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            {saveLabel ?? t('save_changes')}
          </Button>
        </div>
      </div>
    </div>
  );

  return host ? createPortal(bar, host) : bar;
}
