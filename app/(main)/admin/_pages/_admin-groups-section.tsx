'use client';

import { useEffect, useRef, useState } from 'react';
import { Plus, Trash2 } from '@/components/icons';
import { apiFetch } from '@/lib/browser-navigation';
import { Button } from '@/components/ui/button';
import { inputClass, RevertButton, SourceBadge } from '@/components/admin/config-items';
import { cn } from '@/lib/utils';

interface Props {
  value: string[];
  source?: string;
  /** The `stalwartAdminAccess` setting the groups follow. */
  mode: string;
  onChange: (next: string[]) => void;
  onRevert: () => void;
}

/** What /api/admin/groups says about the mail account signed in in this browser. */
interface OwnGroups {
  claim: string;
  signedIn: boolean;
  account?: string;
  groups?: string[] | null;
}

const SHOWN_GROUPS = 20;

function ownGroupsLine(own: OwnGroups): string {
  if (!own.signedIn) {
    return 'No mail account is signed in to this webmail in this browser, so there are no groups to show.';
  }
  const who = own.account || 'Your sign-in';
  if (own.groups == null) {
    return `The identity provider gave no answer for ${who}: that sign-in did not go through it, or it has no userinfo endpoint.`;
  }
  if (own.groups.length === 0) {
    return `The identity provider reports no “${own.claim}” claim for ${who}. Add the scope that carries it under Extra scopes (often “groups”) and sign in again.`;
  }
  const shown = own.groups.slice(0, SHOWN_GROUPS).join(', ');
  const more = own.groups.length - SHOWN_GROUPS;
  return `${who} is in: ${shown}${more > 0 ? ` and ${more} more` : ''}`;
}

export function AdminGroupsSection({ value, source, mode, onChange, onRevert }: Props) {
  const [drafts, setDrafts] = useState<string[]>(() => [...value]);
  const lastEmittedRef = useRef(value);
  const [own, setOwn] = useState<OwnGroups | null>(null);

  // Reset only when the value changes from outside (a save, a revert, a
  // discard), so a row the admin is still filling in stays.
  useEffect(() => {
    if (JSON.stringify(value) === JSON.stringify(lastEmittedRef.current)) return;
    lastEmittedRef.current = value;
    setDrafts([...value]);
  }, [value]);

  useEffect(() => {
    let cancelled = false;
    apiFetch('/api/admin/groups')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (!cancelled && data) setOwn(data); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  function commit(next: string[]) {
    setDrafts(next);
    // A row without a name isn't saved.
    const groups = next.map((d) => d.trim()).filter((d) => d.length > 0);
    lastEmittedRef.current = groups;
    onChange(groups);
  }

  return (
    <div className="space-y-3 py-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div className="min-w-0 sm:pe-4">
          <span className="text-sm font-medium text-foreground">Admin groups</span>
          <p className="text-xs text-muted-foreground mt-1">
            Members of these groups at your identity provider get the same access as Stalwart admin accounts, following the setting above. Only for accounts that sign in with SSO. Enter each name as the provider reports it.
          </p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <SourceBadge source={source} />
          {source === 'admin' && <RevertButton onClick={onRevert} />}
          <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={() => setDrafts((prev) => [...prev, ''])}>
            <Plus className="w-3.5 h-3.5" />
            Add group
          </Button>
        </div>
      </div>

      {drafts.length === 0 && (
        <div className="text-xs text-muted-foreground italic">No admin groups.</div>
      )}

      {drafts.map((d, i) => (
        <div key={i} data-testid="admin-group-row" className="flex items-center gap-2">
          <input
            type="text"
            value={d}
            onChange={(e) => commit(drafts.map((x, j) => (j === i ? e.target.value : x)))}
            placeholder="mail-admins"
            aria-label="Group"
            autoComplete="off"
            spellCheck={false}
            maxLength={256}
            className={cn(inputClass, 'w-full min-w-0 sm:w-80')}
          />
          <button
            type="button"
            onClick={() => commit(drafts.filter((_, j) => j !== i))}
            className="shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-destructive transition-colors"
            title="Remove group"
            aria-label="Remove group"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}

      {own && <p data-testid="own-groups" className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{ownGroupsLine(own)}</p>}

      {mode === 'off' && (
        <p className="text-xs text-muted-foreground">Ignored while Stalwart admin accounts is set to Off.</p>
      )}
    </div>
  );
}
