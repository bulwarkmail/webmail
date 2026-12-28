"use client";

import { useSyncExternalStore } from "react";
import { generateVCard } from "@/lib/vcard/generate";
import { downloadBlob } from "@/lib/download-blob";
import type { ContactCard } from "@/lib/jmap/types";
import { getContactDisplayName } from "@/stores/contact-store";
import { inlineContactMediaForExport } from "@/lib/contact-media";
import { getContactPhotoClient } from "@/hooks/use-contact-photo";
import { bareUid, memberKeys, membersOfGroup } from "@/lib/contacts/merge";
import { exportFileStem } from "@/lib/export-filename";
import { createListeners } from "@/lib/listeners";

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

const withExportUid = (card: ContactCard): ContactCard => (card.uid ? card : { ...card, uid: card.id });

/** A group card whose member keys match the uids its members carry in the export. */
function exportGroupCard(group: ContactCard, members: ContactCard[]): ContactCard {
  const listed = new Set(members.flatMap(memberKeys).map(bareUid));
  const others = Object.entries(group.members ?? {}).filter(([key, on]) => on && !listed.has(bareUid(key)));
  return {
    ...group,
    kind: "group" as const,
    members: Object.fromEntries([...members.map((member) => [member.uid || member.id, true] as const), ...others]),
  };
}

/**
 * When an export includes groups, rewrite each group's members to the uids
 * their cards carry in the file and fill in missing uids so an import puts
 * every group together again.
 */
function prepareForExport(contacts: ContactCard[]): ContactCard[] {
  if (!contacts.some((card) => card.kind === "group")) return contacts;
  return contacts.map((card) => {
    const next = card.kind === "group" ? exportGroupCard(card, membersOfGroup(card, contacts)) : card;
    return withExportUid(next);
  });
}

export function exportContacts(contacts: ContactCard[]): Promise<boolean> {
  return runExport(prepareForExport(contacts), `contacts-${new Date().toISOString().slice(0, 10)}.vcf`);
}

/**
 * A group and the cards of its members in one file. Members are named by the
 * uid their cards carry in it, so an import puts the group together again.
 */
export function exportGroup(group: ContactCard, members: ContactCard[]): Promise<boolean> {
  return runExport(
    [withExportUid(exportGroupCard(group, members)), ...members.map(withExportUid)],
    `${exportFileStem(getContactDisplayName(group) || "group", "group")}.vcf`,
  );
}

function downloadVcf(content: string, filename: string) {
  downloadBlob(new Blob([content], { type: "text/vcard;charset=utf-8" }), filename);
}

