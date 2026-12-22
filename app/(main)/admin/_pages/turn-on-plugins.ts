import { apiFetch } from '@/lib/browser-navigation';
import type { SettingsPolicy } from '@/lib/admin/types';
import type { Translate } from '@/lib/admin/extension-grants';

export interface TurnOnQuestion {
  title: string;
  message: string;
  confirmText: string;
  cancelText: string;
}

export type TurnOnOutcome = 'already-on' | 'turned-on' | 'left-off' | 'failed';

export function turnOnPluginsQuestion(t: Translate): TurnOnQuestion {
  return {
    title: t('turn_on_title'),
    message: t('turn_on_message'),
    confirmText: t('turn_on'),
    cancelText: t('leave_off'),
  };
}

/**
 * After a plugin is installed: if plugins are off for users (the
 * pluginsEnabled gate), ask whether to turn them on, and do it on a yes.
 * Without this an admin installs from the marketplace and nothing happens
 * for anyone, with the switch at the bottom of another page.
 */
export async function offerToTurnOnPlugins(
  ask: (question: TurnOnQuestion) => boolean | Promise<boolean>,
  t: Translate,
): Promise<TurnOnOutcome> {
  try {
    const res = await apiFetch('/api/admin/policy');
    if (!res.ok) return 'failed';
    const etag = res.headers.get('ETag');
    const policy = (await res.json()) as SettingsPolicy;
    if (policy.features?.pluginsEnabled) return 'already-on';
    if (!(await ask(turnOnPluginsQuestion(t)))) return 'left-off';
    const saved = await apiFetch('/api/admin/policy', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...(etag ? { 'If-Match': etag } : {}) },
      body: JSON.stringify({ ...policy, features: { ...policy.features, pluginsEnabled: true } }),
    });
    return saved.ok ? 'turned-on' : 'failed';
  } catch {
    return 'failed';
  }
}

/** Whether plugins are off for users; null when the policy can't be read. */
export async function pluginsOffForUsers(): Promise<boolean | null> {
  try {
    const res = await apiFetch('/api/admin/policy');
    if (!res.ok) return null;
    const policy = (await res.json()) as SettingsPolicy;
    return !policy.features?.pluginsEnabled;
  } catch {
    return null;
  }
}

/** The line added to the "installed" message for each outcome. */
export function turnOnNote(outcome: TurnOnOutcome, t: Translate): string {
  switch (outcome) {
    case 'turned-on': return ` ${t('turn_on_done')}`;
    case 'left-off': return ` ${t('turn_on_left_off')}`;
    case 'failed': return ` ${t('turn_on_failed')}`;
    default: return '';
  }
}
