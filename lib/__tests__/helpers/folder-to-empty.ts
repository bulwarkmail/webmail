import { trashChildren } from '@/lib/folder-trash';
import { emptyFolderMovesToTrash } from '@/stores/email/deletes';
import { useAuthStore } from '@/stores/auth-store';
import { foldersInView } from '@/stores/email/routing';
import type { EmailStore, FolderToEmpty } from '@/stores/email/types';
import type { Mailbox } from '@/lib/jmap/types';

/** What a click on "Empty" for this folder asks about, as the store lists it now. */
export function folderToEmpty(state: EmailStore, id: string): FolderToEmpty {
  const folders = foldersInView(state);
  const folder = folders.find((mb) => mb.id === id) ?? ({ id } as Mailbox);
  return { login: state.viewingAccountId, activeLogin: useAuthStore.getState().activeAccountId, folder, children: trashChildren(folder, folders), count: folder.totalEmails, toTrash: emptyFolderMovesToTrash(folder) };
}
