'use client';

import { useFormatter, useTranslations } from 'next-intl';
import { ASKING_ROW } from '@/components/ui/use-ask-for-account';
import { useAskInPlace } from '@/components/ui/ask-in-place';
import { Button } from '@/components/ui/button';
import { useWaitingText } from '@/hooks/use-waiting-text';
import { dropSetAside, setAsideState, waitingSetAside } from '@/lib/offline/offline-mode';
import { useOfflineStore } from '@/lib/offline/state';

/** What was set aside under this account's name (OFFLINE_SET_ASIDE_KEY): how it stands, since when, and the way to delete it. */
export function SetAsideNote({ account }: { account: string }) {
  const t = useTranslations('offline.set_aside');
  const format = useFormatter();
  const setAside = useOfflineStore((s) => s.setAside);
  const ask = useAskInPlace();
  const items = useWaitingText();
  const textOf = (id: string) => {
    const state = setAsideState(setAside[id]);
    if (state !== 'kept') return state && t(state);
    const waiting = waitingSetAside([[id, setAside[id]]]);
    return waiting ? t('text', { items: items(waiting) }) : t('text_unknown');
  };
  const rows = Object.entries(setAside).filter(([, entry]) => entry.account === account).map(([id, entry]) => ({ id, at: entry.at, text: textOf(id) })).filter((row) => row.text);
  const remove = async (id: string, text: string) => {
    const ok = await ask.confirm({ at: id, title: text, message: t('delete_note'), confirmText: t('delete'), variant: 'destructive' });
    if (ok) void dropSetAside(id);
  };
  return rows.map(({ id, at, text }) => (
    <div key={id} className={ASKING_ROW}>{ask.place(id, (
      <div className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between" data-testid="offline-set-aside">
        <div className="min-w-0">
          <p className="text-sm text-foreground">{text}</p>
          <p className="text-xs text-muted-foreground">{t('since', { date: format.dateTime(at, { dateStyle: 'medium' }) })}</p>
        </div>
        <Button variant="outline" size="sm" className="shrink-0" onClick={() => void remove(id, text!)} data-testid="offline-set-aside-delete">{t('delete')}</Button>
      </div>
    ))}</div>
  ));
}
