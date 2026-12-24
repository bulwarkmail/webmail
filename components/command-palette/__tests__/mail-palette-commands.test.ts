import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { mailKeyHint } from '@/lib/keyboard-shortcuts/key-table';

// Mail registers its palette commands in mail-app.tsx, which is too big to render
// here. Each message action with a key in the shortcuts help is in the palette too,
// under the first key the help lists.
const source = readFileSync(path.join(process.cwd(), 'components/mail/mail-app.tsx'), 'utf8');
const block = source.slice(source.indexOf("useRegisterCommands(t('sidebar.mail')"));

describe('Mail commands in the palette', () => {
  it.each([
    ['reply', 'r'],
    ['reply-all', 'Shift + R'],
    ['forward', 'f'],
    ['star', 's'],
    ['archive', 'e'],
    ['delete', 'Del'],
    ['mark-unread', 'u'],
    ['mark-read', 'Shift + I'],
    ['spam', '!'],
  ] as const)('has %s, shown with %s', (id, key) => {
    const at = block.indexOf(`id: '${id}'`);
    expect(at).toBeGreaterThan(-1);
    const entry = block.slice(at, block.indexOf('}', at));
    const [, action] = /shortcut: mailKeyHint\('([a-z-]+)', keySet\)/.exec(entry) ?? [];
    expect(action).toBeDefined();
    expect(mailKeyHint(action as Parameters<typeof mailKeyHint>[0], 'bulwark')).toBe(key);
  });
});
