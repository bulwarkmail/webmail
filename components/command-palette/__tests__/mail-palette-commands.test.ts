import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { mailKeyHint } from '@/lib/keyboard-shortcuts/key-table';

// Mail registers its palette commands in mail-app.tsx, which is too big to render
// here. Each message action with a key in the shortcuts help is in the palette too,
// under the key the help names.
const source = readFileSync(path.join(process.cwd(), 'components/mail/mail-app.tsx'), 'utf8');
const block = source.slice(source.indexOf("useRegisterCommands(t('sidebar.mail')"));

describe('Mail commands in the palette', () => {
  it.each([
    ['reply', ['reply'], 'r'],
    ['reply-all', ['reply-all'], 'Shift + R'],
    ['forward', ['forward'], 'f'],
    ['star', ['toggle-star'], 's'],
    ['archive', ['archive'], 'e'],
    ['delete', ['delete'], 'Del'],
    ['mark-unread', ['mark-as-unread', 'toggle-read'], 'u'],
    ['mark-read', ['mark-as-read', 'toggle-read'], 'Shift + I'],
    ['spam', ['toggle-spam', 'mark-spam'], '!'],
  ])('has %s, under the key of the set in use', (id, actions, key) => {
    const at = block.indexOf(`id: '${id}'`);
    expect(at).toBeGreaterThan(-1);
    const entry = block.slice(at, block.indexOf('run:', at));
    for (const action of actions) expect(entry).toContain(`'${action}'`);
    expect(entry).toContain('mailKeyHint(');
    expect(actions.map((action) => mailKeyHint(action as never, 'bulwark')).find(Boolean)).toBe(key);
  });
});
