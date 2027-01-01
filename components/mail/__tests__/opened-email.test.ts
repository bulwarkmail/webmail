import { describe, expect, it } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { mailOrigin, markOrigin } from '@/lib/mail-origin';
import { listEmailFor } from '../opened-email';

// Which row of the list a message being opened stands for.

const read = (id: string, account: string, stamps: Partial<Email> = {}) =>
  markOrigin({ id, subject: `${account} ${id}`, ...stamps } as unknown as Email, mailOrigin('https://mail.example', 'own', account));

describe('listEmailFor', () => {
  const rows = [read('m1', 'own'), read('m2', 'own')];

  it('finds a message asked for by its id, or held as another copy', () => {
    expect(listEmailFor(rows, { id: 'm2' })).toBe(rows[1]);
    expect(listEmailFor(rows, { ...rows[1] })).toBe(rows[1]);
    expect(listEmailFor(rows, { id: 'm3' })).toBeUndefined();
  });

  it.each([['', {}], [' and says so', { sourceClientAccountId: 'login', sourceAccountId: 'team' }]])('takes no row for a message held that was read from elsewhere%s', (_how, stamps) => {
    const held = read('m1', 'team', stamps);
    expect(listEmailFor(rows, held)).toBe(held);
  });
});
