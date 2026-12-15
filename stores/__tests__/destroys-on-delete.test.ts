import { describe, expect, it } from 'vitest';
import { destroysOnDelete } from '@/stores/email/deletes';

// What Delete destroys, from the message's folders, its account's Trash and
// Junk (by role) and the two settings alone. A message in Trash and in another
// folder was destroyed, also from the Inbox.

const A = { trash: ['a-trash'], junk: ['a-junk'] };
const trashOff = { deleteAction: 'trash', permanentlyDeleteJunk: false };
const trashOn = { deleteAction: 'trash', permanentlyDeleteJunk: true };
const permanent = { deleteAction: 'permanent', permanentlyDeleteJunk: false };

const TABLE: Array<[string, string[], typeof A, typeof trashOff, boolean]> = [
  ['only in Trash', ['a-trash'], A, trashOff, true],
  ['in Trash and the Inbox', ['a-trash', 'a-inbox'], A, trashOff, false],
  ['in Trash, Sent and the Inbox', ['a-trash', 'a-sent', 'a-inbox'], A, trashOff, false],
  ['only in the Inbox', ['a-inbox'], A, trashOff, false],
  ['in no folder', [], A, trashOff, false],
  ['only in Junk, spam kept', ['a-junk'], A, trashOff, false],
  ['only in Junk, spam deleted for good', ['a-junk'], A, trashOn, true],
  ['in Junk and Trash, spam deleted for good', ['a-junk', 'a-trash'], A, trashOn, true],
  ['in Junk and Trash, spam kept', ['a-junk', 'a-trash'], A, trashOff, false],
  ['in Junk and the Inbox, spam deleted for good', ['a-junk', 'a-inbox'], A, trashOn, false],
  // Another account's Trash is not this message's.
  ['account B\'s message judged against account A\'s Trash', ['b-trash'], A, trashOff, false],
  // A name is not a role: without a Trash role nothing is destroyed.
  ['an account with no Trash role', ['a-deleted-items'], { trash: [], junk: [] }, trashOff, false],
  // "Delete permanently" is the user's choice for every message.
  ['anywhere, with "Delete permanently"', ['a-inbox'], A, permanent, true],
  ['in Trash and the Inbox, with "Delete permanently"', ['a-trash', 'a-inbox'], A, permanent, true],
];

describe('destroysOnDelete', () => {
  it.each(TABLE)('%s', (_name, folders, account, settings, expected) => {
    expect(destroysOnDelete(folders, account, settings)).toBe(expected);
  });
});
