import { describe, expect, it } from 'vitest';
import { emptyFolderMovesToTrashFor } from '@/stores/email/deletes';

// "When emptying a folder" (#2802). Trash and Spam are always gone for good.
// `default` follows the delete action, which is what an existing setting does.

const inbox = { role: 'inbox' };
const trash = { role: 'trash' };
const junk = { role: 'junk' };

describe('emptyFolderMovesToTrashFor', () => {
  it('follows the delete action when the setting is left at its default', () => {
    expect(emptyFolderMovesToTrashFor(inbox, { deleteAction: 'trash', emptyFolderAction: 'default' })).toBe(true);
    expect(emptyFolderMovesToTrashFor(inbox, { deleteAction: 'trash-and-read', emptyFolderAction: 'default' })).toBe(true);
    expect(emptyFolderMovesToTrashFor(inbox, { deleteAction: 'permanent', emptyFolderAction: 'default' })).toBe(false);
    // A stored setting from before this choice existed has no value of its own.
    expect(emptyFolderMovesToTrashFor(inbox, { deleteAction: 'trash' })).toBe(true);
    expect(emptyFolderMovesToTrashFor(inbox, { deleteAction: 'permanent' })).toBe(false);
  });

  it('can move to the Trash even when deleting a message is permanent', () => {
    expect(emptyFolderMovesToTrashFor(inbox, { deleteAction: 'permanent', emptyFolderAction: 'trash' })).toBe(true);
  });

  it('can delete for good even when deleting a message moves it to the Trash', () => {
    expect(emptyFolderMovesToTrashFor(inbox, { deleteAction: 'trash', emptyFolderAction: 'permanent' })).toBe(false);
  });

  it('always deletes Trash and Spam for good', () => {
    for (const folder of [trash, junk]) {
      for (const emptyFolderAction of ['default', 'trash', 'permanent']) {
        expect(emptyFolderMovesToTrashFor(folder, { deleteAction: 'trash', emptyFolderAction })).toBe(false);
      }
    }
  });
});
