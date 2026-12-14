"use client";

import { useTranslations } from "next-intl";
import { Avatar } from "@/components/ui/avatar";
import { SelectionPane, type SelectionAction } from "@/components/ui/selection-pane";
import type { ContactCard } from "@/lib/jmap/types";
import { getContactDisplayName, getContactPhotoRef, getContactPrimaryEmail, type ContactPhotoRef } from "@/stores/contact-store";
import { formatRecipient } from "@/lib/email-composer-utils";

/** The most names the pane lists; the rest is "and N more". */
const NAMES_SHOWN = 8;
/** The most avatars over the title. */
const AVATARS_SHOWN = 3;

/**
 * One new message to the selected contacts, in To as Outlook does: their first address
 * each, without the same address twice; contacts without one are left out.
 */
export function selectionRecipients(contacts: readonly ContactCard[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const contact of contacts) {
    const email = getContactPrimaryEmail(contact).trim();
    const key = email.toLowerCase();
    if (!email || seen.has(key)) continue;
    seen.add(key);
    const name = getContactDisplayName(contact);
    out.push(formatRecipient(name && name !== email ? name : "", email));
  }
  return out;
}

/** Someone in the selection: a contact, or an entry of the directory. */
export interface SelectedPerson {
  key: string;
  name: string;
  email: string;
  photo?: ContactPhotoRef | null;
}

export function contactAsPerson(contact: ContactCard): SelectedPerson {
  return {
    key: contact.id,
    name: getContactDisplayName(contact),
    email: getContactPrimaryEmail(contact),
    photo: getContactPhotoRef(contact) ?? null,
  };
}

interface ContactSelectionViewProps {
  people: SelectedPerson[];
  primary?: SelectionAction | null;
  actions: SelectionAction[];
  /** Plugins' rows. */
  extra?: React.ReactNode;
  onClear: () => void;
}

/**
 * The detail pane while contacts are ticked (pim-p3-7): who is selected, Send email,
 * and every other action for all of them. The open contact's card goes, so nothing on
 * screen acts on one contact while several are chosen.
 */
export function ContactSelectionView({ people, primary, actions, extra, onClear }: ContactSelectionViewProps) {
  const t = useTranslations("ux_p3_pim_pc");
  const title = t("selection_title", { count: people.length });
  const names = people.slice(0, NAMES_SHOWN).map((p) => p.name || p.email);
  const rest = people.length - names.length;
  return (
    <SelectionPane
      testId="contact-selection-pane"
      title={title}
      media={(
        <div className="flex -space-x-3 rtl:space-x-reverse">
          {people.slice(0, AVATARS_SHOWN).map((p) => (
            <Avatar key={p.key} name={p.name} email={p.email} contactPhoto={p.photo ?? null} size="lg" className="ring-2 ring-background" />
          ))}
        </div>
      )}
      subtitle={(
        <span data-testid="contact-selection-names">
          {names.join(", ")}
          {rest > 0 && <> {t("selection_more", { count: rest })}</>}
        </span>
      )}
      primary={primary}
      actions={actions}
      extra={extra}
      onClear={onClear}
    />
  );
}
