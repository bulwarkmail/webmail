import { describe, expect, it } from 'vitest';
import { createTranslator } from 'use-intl/core';
import { loadFirstScreenCatalog } from '@/i18n/catalog';
import { confirmMailRemoval, type RemovalConfirmT } from '@/lib/mail-removal-confirm';
import { useSettingsStore } from '@/stores/settings-store';

// The mail view's questions before a delete or an archive draw from the first
// screen's catalog: a Delete pressed before the rest of the catalog arrived
// opened a dialog with an empty title and message. A missing key draws as
// nothing there, as IntlProvider's fallback does.

describe("the list's delete and archive questions on the first screen", () => {
  it.each(['en', 'de', 'ja'])('have their words in %s', async (locale) => {
    const messages = await loadFirstScreenCatalog(locale, `/${locale}/mail/folder/inbox`);
    const translator = (namespace?: string) => createTranslator({ locale, messages, namespace: namespace as never, getMessageFallback: () => '', onError: () => {} }) as unknown as (key: string, values?: Record<string, unknown>) => string;
    useSettingsStore.setState({ confirmDelete: true, confirmArchive: true } as never);
    for (const kind of ['delete', 'archive'] as const) {
      for (const count of [1, 3]) {
        let asked: { title: string; message?: string; confirmText?: string } | undefined;
        await confirmMailRemoval(kind, count, async (question) => { asked = question as never; return true; }, translator('remove_questions') as RemovalConfirmT);
        expect(asked?.title, `${kind} ${count}`).toBeTruthy();
        expect(asked?.message, `${kind} ${count}`).toBeTruthy();
        expect(asked?.confirmText, `${kind} ${count}`).toBeTruthy();
      }
    }
    // The batch question ("Delete these emails?").
    const t = translator();
    expect(t('remove_questions.delete_confirm_title')).toBeTruthy();
    expect(t('remove_questions.delete_confirm_message', { count: 3 })).toBeTruthy();
  });
});
