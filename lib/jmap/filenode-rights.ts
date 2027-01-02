import type { FileNodeRights } from './types';

type WithRights = { myRights?: FileNodeRights };

/**
 * What the user may do with a file in `folder`: its own rights when the
 * server gives it some (Stalwart 0.16), else the folder's. On Stalwart 1.x
 * only folders have rights, and they hold for the files in them
 * (draft-ietf-jmap-filenode, section 5). Undefined when neither says
 * anything: a file at the top of the drive, or in a folder the user can't
 * read (one listed only as the way down to it has every right false). A
 * file's `mayShare` isn't asked here: shares go on folders there.
 */
export function rightsOnFile(file: WithRights, folder: WithRights | null | undefined): FileNodeRights | undefined {
  return file.myRights ?? (folder?.myRights?.mayRead ? folder.myRights : undefined);
}

/**
 * Whether this login may save new content into the file. Without any rights
 * to go by, the server decides at the save.
 */
export function mayEditContent(file: WithRights, folder?: WithRights | null): boolean {
  const rights = rightsOnFile(file, folder);
  return !rights || !!rights.mayModifyContent;
}
