import { remembered } from "@/lib/remembered";

/**
 * Whether a list row's email has a real attachment (not only inline images),
 * kept between visits. After a reload the parts are not loaded yet; with
 * this a row starts with the right paperclip and at its final height instead
 * of holding a chip row it drops a moment later. The parts' answer always
 * replaces it. An email's parts never change, so entries only go when the
 * cap pushes them out. Nothing of the message is kept but the yes or no.
 */
const memory = remembered<boolean>({
  key: "bulwark-list-attachments-v1",
  max: 2000,
  parse: (raw) => (typeof raw === "boolean" ? raw : undefined),
});

/** Entries are kept per login and JMAP account: ids repeat across them. */
export function listAttachmentScope(loginId: string, accountId: string): string {
  return `${loginId}|${accountId}`;
}

/** The last answer for this email, or undefined when there is none. */
export function rememberedListAttachment(scope: string, emailId: string): boolean | undefined {
  return memory.get(scope, emailId);
}

export function rememberListAttachment(scope: string, emailId: string, hasRealAttachment: boolean): void {
  memory.set(scope, emailId, hasRealAttachment);
}

/** For tests: read storage again. */
export function reloadListAttachmentMemory(): void {
  memory.reload();
}
