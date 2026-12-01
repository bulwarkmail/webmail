import type { Mailbox } from "@/lib/jmap/types";

/** The dedicated, personal, root-level delivery folder. */
export function isNewsletterMailbox(mailbox: Mailbox | undefined): boolean {
  return (
    !!mailbox &&
    !mailbox.isShared &&
    !mailbox.parentId &&
    !mailbox.role &&
    mailbox.name.trim().toLowerCase() === "newsletters"
  );
}

/** Keep Newsletters with Inbox and Drafts; Scheduled is inserted after Drafts by the sidebar. */
export function orderNewsletterMailbox<T extends Mailbox>(folders: T[]): T[] {
  const newsletters = folders.filter(isNewsletterMailbox);
  if (!newsletters.length) return folders;
  const others = folders.filter((folder) => !isNewsletterMailbox(folder));
  const drafts = others.findIndex((folder) => folder.role === "drafts");
  const inbox = others.findIndex((folder) => folder.role === "inbox");
  const position = (drafts >= 0 ? drafts : inbox) + 1;
  return [
    ...others.slice(0, position),
    ...newsletters,
    ...others.slice(position),
  ];
}
