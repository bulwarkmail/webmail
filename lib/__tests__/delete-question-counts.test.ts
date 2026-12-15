import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTranslator } from 'use-intl/core';

// The question before a conversation row is deleted for good, and the one
// for a set where some go for good and some to Trash, say how many, in every
// language. "Delete this conversation forever?" said "You can't get its
// messages back." with no number.

const dir = join(process.cwd(), 'locales');
const locales = readdirSync(dir);

// The wording speaks to the reader as the rest of its file does, and can't
// be read as "your messages" for the conversation's messages.
describe('the conversation questions in de and nl', () => {
  const read = (locale: string) => JSON.parse(readFileSync(join(dir, locale, 'common.json'), 'utf8'));
  it('use "je" in nl, as the file does', () => {
    expect(read('nl').email_list.confirm_remove.archive_conversation_message).not.toMatch(/\buw\b/);
  });
  it('say "the messages in it" in de, not "your messages"', () => {
    const de = read('de');
    for (const text of [de.email_list.confirm_remove.delete_conversation_message, de.email_list.confirm_remove.archive_conversation_message, de.mail_p3_actions.delete_conversation_forever_message]) {
      expect(text).not.toMatch(/Ihre (# )?Nachricht/);
    }
  });
});

describe.each(locales)('%s', (locale) => {
  const messages = JSON.parse(readFileSync(join(dir, locale, 'common.json'), 'utf8'));
  const t = createTranslator({ locale, messages, namespace: 'mail_p3_actions' });
  // The number as the language writes it (Persian uses its own digits).
  const n = (value: number) => new Intl.NumberFormat(locale).format(value);

  it('says how many messages of the conversation go for good', () => {
    expect(t('delete_conversation_forever_message', { count: 7 })).toContain(n(7));
  });

  it('says how many go for good and how many to Trash', () => {
    const text = t('delete_mixed_message', { forever: 7, trash: 5 });
    expect(text).toContain(n(7));
    expect(text).toContain(n(5));
  });
});
