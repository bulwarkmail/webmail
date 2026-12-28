"use client";

import { useSyncExternalStore } from "react";
import { generateVCard } from "@/lib/vcard/generate";
import { downloadBlob } from "@/lib/download-blob";
import type { ContactCard } from "@/lib/jmap/types";
import { getContactDisplayName, memberKeyAddress } from "@/stores/contact-store";
import { inlineContactMediaForExport } from "@/lib/contact-media";
import { getContactPhotoClient } from "@/hooks/use-contact-photo";
import { bareUid, membersOfGroup } from "@/lib/contacts/merge";
import { exportFileStem } from "@/lib/export-filename";
import { createListeners } from "@/lib/listeners";
import { generateUUID } from "@/lib/uuid";

// On Stalwart 1.0 an export first downloads every photo, which takes a while
// for a large address book; a second click meanwhile would start it all over.
let exporting = false;
const busyListeners = createListeners();

function setExporting(value: boolean): void {
  exporting = value;
  busyListeners.notify();
}

/** Whether a vCard export is running; the export buttons show it and wait. */
export function useContactExportBusy(): boolean {
  return useSyncExternalStore(busyListeners.subscribe, () => exporting, () => false);
}

/**
 * Builds the .vcf and hands it to the browser. Resolves false, doing nothing,
 * while another export is still running.
 */
async function runExport(contacts: ContactCard[], filename: string): Promise<boolean> {
  if (exporting) return false;
  setExporting(true);
  try {
    // Blob media (Stalwart 1.0) become data: URIs, which a vCard carries inline.
    const cards = await inlineContactMediaForExport(contacts, getContactPhotoClient);
    downloadVcf(generateVCard(cards), filename);
    return true;
  } finally {
    setExporting(false);
  }
}

export function exportContact(contact: ContactCard): Promise<boolean> {
  const name = getContactDisplayName(contact) || "contact";
  return runExport([contact], `${exportFileStem(name, "contact")}.vcf`);
}

function freshExportUid(used: Set<string>): string {
  for (;;) {
    const raw = generateUUID();
    if (!used.has(raw)) {
      used.add(raw);
      return `urn:uuid:${raw}`;
    }
  }
}

/**
 * Gives every card in an export a UID that is unique across the file (comparing
 * bare UIDs). Explicit UIDs are kept first; cards without one use their id when
 * free, and any repeat gets a fresh `urn:uuid:` UID.
 */
function allocateExportUids(cards: ContactCard[]): Map<ContactCard, string> {
  const used = new Set<string>();
  const assigned = new Map<ContactCard, string>();

  for (const card of cards) {
    if (!card.uid || memberKeyAddress(card.uid)) continue;
    const key = bareUid(card.uid);
    if (!used.has(key)) {
      used.add(key);
      assigned.set(card, card.uid);
    }
  }

  for (const card of cards) {
    if (assigned.has(card)) continue;
    if (!card.uid && card.id && !memberKeyAddress(card.id)) {
      const key = bareUid(card.id);
      if (!used.has(key)) {
        used.add(key);
        assigned.set(card, card.id);
        continue;
      }
    }
    assigned.set(card, freshExportUid(used));
  }

  return assigned;
}

/**
 * A group card whose `members` list only cards of the same login and account
 * present in the file (by their exported UIDs), plus direct `mailto:` members.
 */
function exportGroupCard(
  group: ContactCard,
  members: ContactCard[],
  exportUids: ReadonlyMap<ContactCard, string>,
): ContactCard {
  const resolved = members
    .map((member) => exportUids.get(member))
    .filter((uid): uid is string => !!uid)
    .map((uid) => [uid, true] as const);
  const mailto = Object.entries(group.members ?? {})
    .filter(([key, on]) => on && memberKeyAddress(key) !== null)
    .map(([key]) => [key, true] as const);
  return {
    ...group,
    kind: "group" as const,
    uid: exportUids.get(group) ?? group.uid,
    members: Object.fromEntries([...resolved, ...mailto]),
  };
}

/**
 * Strict account and login match for vCard export: a group only links to cards
 * known to belong to the same login and account.
 */
function sameExportAccount(group: ContactCard, card: ContactCard): boolean {
  if (Boolean(group.isShared) !== Boolean(card.isShared)) return false;
  if (group.isShared && (!group.accountId || group.accountId !== card.accountId)) return false;
  const same = (a?: string, b?: string) => !a || !b || a === b;
  return same(group.accountId, card.accountId) && (group.localAccountId ?? "") === (card.localAccountId ?? "");
}

/**
 * When an export includes groups, give every card an unambiguous UID and write
 * each group's members using the exported UIDs of its same-account cards.
 */
function prepareForExport(contacts: ContactCard[]): ContactCard[] {
  if (!contacts.some((card) => card.kind === "group")) return contacts;
  const exportUids = allocateExportUids(contacts);
  return contacts.map((card) => (
    card.kind === "group"
      ? exportGroupCard(card, membersOfGroup(card, contacts).filter((member) => sameExportAccount(card, member)), exportUids)
      : { ...card, uid: exportUids.get(card)! }
  ));
}

export function exportContacts(contacts: ContactCard[]): Promise<boolean> {
  return runExport(prepareForExport(contacts), `contacts-${new Date().toISOString().slice(0, 10)}.vcf`);
}

/**
 * A group and the cards of its members in one file. Members are named by the
 * uid their cards carry in it, so an import puts the group together again.
 */
export function exportGroup(group: ContactCard, members: ContactCard[]): Promise<boolean> {
  const sameAccountMembers = members.filter((member) => member.id !== group.id && sameExportAccount(group, member));
  const exportUids = allocateExportUids([group, ...sameAccountMembers]);
  return runExport(
    [
      exportGroupCard(group, sameAccountMembers, exportUids),
      ...sameAccountMembers.map((member) => ({ ...member, uid: exportUids.get(member)! })),
    ],
    `${exportFileStem(getContactDisplayName(group) || "group", "group")}.vcf`,
  );
}

function downloadVcf(content: string, filename: string) {
  downloadBlob(new Blob([content], { type: "text/vcard;charset=utf-8" }), filename);
}

