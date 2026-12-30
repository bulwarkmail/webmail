"use client";

import { PANE_HEAD_CLASS, PANE_HEAD_TITLE_CLASS } from "@/components/ui/pane-head";
import { useCollectionDefaults } from '@/stores/collection-defaults';
import { useState, useMemo, useRef, useEffect, useId } from "react";
import { useCornerInUse } from "@/hooks/use-corner-in-use";
import { useCloseBesideControls } from "@/hooks/use-close-beside-controls";
import { useLocale, useTranslations } from "next-intl";
import { X, Plus, User, Building, Camera } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { DateField, invalidDateField } from "@/components/ui/date-field";
import { Avatar } from "@/components/ui/avatar";
import { findContactPhotoEntry, getContactPhotoRef, type ContactPhotoRef } from "@/stores/contact-store";
import type { ContactSaveOptions } from "@/lib/contact-media";
import { cn } from "@/lib/cn";
import { addressStyle, addressToParts, countryCodeFromName, partsToComponents, type AddressStyle } from "@/lib/address-format";
import { useBottomControls } from "@/hooks/use-bottom-controls";
import type { ContactCard, ContactOnlineService, ContactAnniversary, ContactPersonalInfo, AddressBook, ContactAddress, ContactMedia } from "@/lib/jmap/types";
import { useCollectionNames } from "@/hooks/use-collection-names";
import { AccountGroupedOptions } from "@/components/calendar/calendar-select";
import { cardNameFromText, hasStandInName, standInCardName } from "@/lib/contacts/card-name";
import { blankContactKeywords, contactKeywordNames } from "@/lib/contacts/keywords";
import { OrganizationInput } from "./organization-input";
import {
  PHONE_FEATURES, PHONE_LABEL, compact, contextOf, contextsToSave, entriesToSave,
  firstEntryToSave, isUntouchedRow, mediaForPhotoEdit, notesToSave, phoneTypeOf, shownNoteKey, shownTitleKey, stringToPartialDate,
  titlesToSave, unitsToSave,
  type AddressEntry, type AnniversaryEntry, type EmailEntry, type OnlineServiceEntry, type PersonalInfoEntry,
  type PhoneEntry, type PhotoEdit,
} from "./contact-form-model";
import { MAX_CONTACT_PHOTO_BYTES, processImageFile } from "./contact-photo-file";
import { CategoryComboBox } from "./category-combo-box";
import { anniversaryDateToString } from "@/lib/vcard/dates";

const CONTEXTS = ["work", "private"];
/** Fields the form adds with a link of their own under the essentials. */
type Revealable = "address" | "birthday" | "note" | "nickname";
/** An option for a value the card had that the select doesn't offer, so it shows as stored. */
function storedOption(value: string | undefined, offered: string[], text?: string) {
  if (!value || offered.includes(value)) return null;
  return <option value={value}>{text ?? value}</option>;
}

export interface ContactCreatePrefill {
  email?: string;
  name?: string;
  /** "Copy to new contact": the new card starts with this card's fields, its photo left out. */
  copyOf?: ContactCard;
}

/** What the form's fields hold. */
interface ContactFormFields {
  prefix: string;
  givenName: string;
  additionalName: string;
  surname: string;
  suffix: string;
  nickname: string;
  emails: EmailEntry[];
  phones: PhoneEntry[];
  organization: string;
  department: string;
  isOrg: boolean;
  jobTitle: string;
  role: string;
  addresses: AddressEntry[];
  onlineServices: OnlineServiceEntry[];
  anniversaries: AnniversaryEntry[];
  personalInfoEntries: PersonalInfoEntry[];
  keywordsStr: string;
  categoryDraft: string;
  note: string;
  genderSex: string;
  genderIdentity: string;
  calendarUri: string;
  schedulingUri: string;
  freeBusyUri: string;
  selectedBookId: string;
}

/** The form as it opened: what tells whether anything changed, and what a save sends. */
interface ContactFormStart {
  fields: string;
  propertyFields: string;
  rows: Pick<ContactFormFields, "emails" | "phones" | "addresses" | "onlineServices" | "anniversaries" | "personalInfoEntries" | "department">;
  use: Record<"nickname" | "nameDetails" | "workDetails" | "note" | "categories" | "org" | "gender" | "calendar", boolean>;
}

/** A form with unsaved changes, to open it again as it was. */
export interface ContactFormDraft {
  /** ContactFormFields as JSON. */
  fields: string;
  photo: PhotoEdit;
  revealed: ReadonlySet<Revealable>;
  moreOpen: boolean;
  start: ContactFormStart;
}

interface ContactFormProps {
  contact?: ContactCard | null;
  addressBooks?: AddressBook[];
  allKeywords?: string[];
  /** Organization names the loaded cards use, offered while typing one. */
  allOrganizations?: string[];
  defaultAddressBookId?: string;
  /** Prefills the create form (ignored when `contact` is set). */
  prefill?: ContactCreatePrefill;
  /** `options.photoKey` names the `media` entry holding a newly picked photo. */
  onSave: (data: Partial<ContactCard>, options?: ContactSaveOptions) => Promise<void>;
  onCancel: () => void;
  /**
   * Reads the card as the server has it now, or null when it can't. When the
   * photo changed, `media` is rebuilt on it instead of on `contact`, which
   * may be older.
   */
  loadCurrentMedia?: () => Promise<Pick<ContactCard, "media"> | null>;
  /** Opens the form with what a draft held instead of what the card holds. */
  restore?: ContactFormDraft;
  /** Reports what the form holds while it has changes not yet saved, else null. */
  onDraftChange?: (draft: ContactFormDraft | null) => void;
}

function Select({ value, onChange, children, className, id, disabled, "aria-label": ariaLabel }: {
  value: string;
  disabled?: boolean;
  onChange: (e: React.ChangeEvent<HTMLSelectElement>) => void;
  children: React.ReactNode;
  className?: string;
  id?: string;
  "aria-label"?: string;
}) {
  return (
    <select
      id={id}
      aria-label={ariaLabel}
      disabled={disabled}
      value={value}
      onChange={onChange}
      className={cn(
        "text-sm bg-transparent border border-input rounded-md px-2.5 py-2 text-foreground",
        "focus:outline-hidden",
        "hover:border-muted-foreground/50 transition-colors",
        className
      )}
    >
      {children}
    </select>
  );
}

export function ContactForm({ contact: editedContact, addressBooks, allKeywords, allOrganizations, defaultAddressBookId, prefill, onSave, onCancel, loadCurrentMedia, restore, onDraftChange }: ContactFormProps) {
  useCornerInUse();
  const shownName = useCollectionNames();
  const t = useTranslations("contacts.form");
  const tx = useTranslations("ux_pim_contact");
  const locale = useLocale();
  const isEditing = !!editedContact;
  const [held] = useState(() => (restore ? JSON.parse(restore.fields) as ContactFormFields : null));
  // The card the fields start from: the one being edited, or the one a new
  // card copies. Only an edited card's photo and unchanged properties are kept.
  const contact = editedContact ?? prefill?.copyOf;
  // The header's close goes to its start when the window's own close is at its end.
  const [header, setHeader] = useState<HTMLDivElement | null>(null);
  const closeFirst = useCloseBesideControls(header);
  // Ids that tie each visible label to its field.
  const fieldIdBase = useId();
  const fieldId = (key: string) => `${fieldIdBase}-${key}`;

  // Split a free-form display name into given/surname for prefill.
  const prefillGivenName = (() => {
    if (contact || !prefill?.name) return "";
    const parts = prefill.name.trim().split(/\s+/);
    return parts[0] || "";
  })();
  const prefillSurname = (() => {
    if (contact || !prefill?.name) return "";
    const parts = prefill.name.trim().split(/\s+/);
    return parts.slice(1).join(" ");
  })();

  // An address or organization standing in for the name is no first name.
  const nameIsStandIn = !!contact && hasStandInName(contact);
  // A card with only a display name (`full`) shows that, split into its parts.
  const nameParts = nameIsStandIn ? []
    : contact?.name?.components?.length ? contact.name.components
      : contact?.name?.full?.trim() ? cardNameFromText(contact.name.full).components ?? [] : [];
  const cameUnnamed = !!editedContact && nameParts.length === 0;
  // Accept JSContact-standard kinds (RFC 9553) and legacy vCard-style aliases.
  const findComponent = (...kinds: string[]) =>
    nameParts.find(c => kinds.includes(c.kind))?.value || "";

  // The form's fields for an address: street name and house number in one
  // field, in the order of the address's country ("Hauptstraße 1").
  function addressToFlat(key: string, a: ContactAddress): AddressEntry {
    return {
      key,
      ...addressToParts(a, locale),
      context: contextOf(a.contexts),
    };
  }

  const [prefix, setPrefix] = useState(held?.prefix ?? findComponent("title", "prefix"));
  const [givenName, setGivenName] = useState(held?.givenName ?? (findComponent("given") || prefillGivenName));
  const [additionalName, setAdditionalName] = useState(held?.additionalName ?? findComponent("given2", "additional", "middle"));
  const [surname, setSurname] = useState(held?.surname ?? (findComponent("surname") || prefillSurname));
  const [suffix, setSuffix] = useState(held?.suffix ?? findComponent("generation", "suffix"));

  const [nickname, setNickname] = useState(
    held?.nickname ?? (contact?.nicknames ? Object.values(contact.nicknames)[0]?.name || "" : "")
  );

  const [emails, setEmails] = useState<EmailEntry[]>(() => {
    if (held) return held.emails;
    if (contact?.emails && Object.keys(contact.emails).length > 0) {
      return Object.entries(contact.emails).map(([key, e]) => ({
        key,
        address: e.address,
        context: contextOf(e.contexts),
      }));
    }
    return [{ address: prefill?.email || "", context: "" }];
  });

  const [phones, setPhones] = useState<PhoneEntry[]>(() => {
    if (held) return held.phones;
    if (contact?.phones && Object.keys(contact.phones).length > 0) {
      return Object.entries(contact.phones).map(([key, p]) => ({
        key,
        number: p.number,
        context: contextOf(p.contexts),
        feature: phoneTypeOf(p),
        label: p.label?.trim() ? p.label : "",
      }));
    }
    // A new card, or one without a number, offers one: a phone is what most contacts need.
    return [{ number: "", context: "", feature: "", label: "" }];
  });

  const [organization, setOrganization] = useState(
    held?.organization ?? (contact?.organizations ? Object.values(contact.organizations)[0]?.name || "" : "")
  );
  const [department, setDepartment] = useState(
    held?.department ?? (contact?.organizations ? (Object.values(contact.organizations)[0]?.units?.[0]?.name || "") : "")
  );

  // A card may describe an organization instead of a person (RFC 9553 kind "org").
  // Older cards predate the explicit kind, so fall back to "has an org name but no
  // personal name".
  const [isOrg, setIsOrg] = useState(() => {
    if (held) return held.isOrg;
    if (!contact) return false;
    if (contact.kind) return contact.kind === "org";
    const hasPersonName = !!(findComponent("given") || findComponent("surname"));
    return !hasPersonName && !!Object.values(contact.organizations || {})[0]?.name;
  });

  const shownTitle = (kind: "title" | "role") => contact?.titles?.[shownTitleKey(contact.titles, kind) ?? ""]?.name || "";
  const [jobTitle, setJobTitle] = useState(() => held?.jobTitle ?? shownTitle("title"));
  const [role, setRole] = useState(() => held?.role ?? shownTitle("role"));

  const [addresses, setAddresses] = useState<AddressEntry[]>(() => {
    if (held) return held.addresses;
    if (contact?.addresses) {
      return Object.entries(contact.addresses).map(([key, a]) => addressToFlat(key, a));
    }
    return [];
  });

  const [onlineServices, setOnlineServices] = useState<OnlineServiceEntry[]>(() => {
    if (held) return held.onlineServices;
    if (contact?.onlineServices) {
      return Object.entries(contact.onlineServices).map(([key, s]) => ({
        key,
        uri: s.uri,
        service: s.service || "",
        label: s.label || "",
      }));
    }
    return [];
  });

  const [anniversaries, setAnniversaries] = useState<AnniversaryEntry[]>(() => {
    if (held) return held.anniversaries;
    if (contact?.anniversaries) {
      return Object.entries(contact.anniversaries).map(([key, a]) => ({
        key,
        date: anniversaryDateToString(a.date),
        kind: a.kind,
      }));
    }
    return [];
  });

  const [personalInfoEntries, setPersonalInfoEntries] = useState<PersonalInfoEntry[]>(() => {
    if (held) return held.personalInfoEntries;
    if (contact?.personalInfo) {
      return Object.entries(contact.personalInfo).map(([key, p]) => ({
        key,
        value: p.value,
        kind: p.kind,
        level: p.level || "",
      }));
    }
    return [];
  });

  const [keywordsStr, setKeywordsStr] = useState(
    held?.keywordsStr ?? (contactKeywordNames(contact?.keywords).join(", "))
  );
  // Text typed in the Categories field but not added with Enter yet: Save
  // adds it, so it isn't lost.
  const [categoryDraft, setCategoryDraft] = useState(held?.categoryDraft ?? "");

  const [note, setNote] = useState(
    held?.note ?? (contact?.notes?.[shownNoteKey(contact.notes) ?? ""]?.note || "")
  );

  const [genderSex, setGenderSex] = useState(held?.genderSex ?? (contact?.speakToAs?.grammaticalGender || ""));
  const [genderIdentity, setGenderIdentity] = useState(
    held?.genderIdentity ?? (contact?.speakToAs?.pronouns ? Object.values(contact.speakToAs.pronouns)[0]?.pronouns || "" : "")
  );
  const [calendarUri, setCalendarUri] = useState(held?.calendarUri ?? (contact?.calendarUri || ""));
  const [schedulingUri, setSchedulingUri] = useState(held?.schedulingUri ?? (contact?.schedulingUri || ""));
  const [freeBusyUri, setFreeBusyUri] = useState(held?.freeBusyUri ?? (contact?.freeBusyUri || ""));

  // Address book selection
  const defaultBook = useCollectionDefaults('book', addressBooks).current;
  const currentBookId = useMemo(() => {
    if (contact?.addressBookIds) {
      const ids = Object.keys(contact.addressBookIds).filter(k => contact.addressBookIds[k]);
      if (ids.length > 0) {
        // addressBookIds are already namespaced for shared contacts (e.g. "accountId:bookId")
        // so we can use them directly to match addressBook entries
        return ids[0];
      }
    }
    if (defaultAddressBookId && addressBooks?.some(b => b.id === defaultAddressBookId)) {
      return defaultAddressBookId;
    }
    // New contacts land in the account's default book unless told otherwise -
    // preselect it so the form shows where the contact will actually go.
    if (!editedContact && defaultBook) return defaultBook.id;
    return "";
  }, [contact, editedContact, defaultAddressBookId, addressBooks, defaultBook]);
  const [selectedBookId, setSelectedBookId] = useState(held?.selectedBookId ?? currentBookId);

  // The stored photo may be a data: URI (Stalwart 0.16) or a blob (1.0); the
  // form only ever writes the photo the user picks, never the one it shows.
  const initialPhotoKey = useMemo(() => (editedContact ? findContactPhotoEntry(editedContact)?.[0] : undefined), [editedContact]);
  const [photoEdit, setPhotoEdit] = useState<PhotoEdit>(restore?.photo ?? { kind: "unchanged" });
  const previewPhoto: ContactPhotoRef | null =
    photoEdit.kind === "new" ? { uri: photoEdit.uri }
      : photoEdit.kind === "unchanged" && editedContact ? getContactPhotoRef(editedContact) ?? null
        : null;
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [photoUploading, setPhotoUploading] = useState(false);
  const photoInputRef = useRef<HTMLInputElement>(null);

  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A missing person name is said under the name fields, which turn red,
  // not a second time in the banner at the top.
  const nameMissing = !isOrg && error === t("name_required");
  const [emailErrors, setEmailErrors] = useState<Record<number, string>>({});

  // Everything the user can edit, to tell whether anything changed since the
  // form opened and to open it again as it was (R5).
  const fields = JSON.stringify({
    prefix, givenName, additionalName, surname, suffix, nickname, emails, phones, organization,
    department, isOrg, jobTitle, role, addresses, onlineServices, anniversaries, personalInfoEntries,
    keywordsStr, categoryDraft, note, genderSex, genderIdentity, calendarUri, schedulingUri, freeBusyUri, selectedBookId,
  } satisfies ContactFormFields);

  // What each card property is built from. Saving an existing card sends only
  // the properties whose fields changed, so the rest stay exactly as stored,
  // structured address parts included (#pim-4).
  const personNamed = !!(givenName.trim() || surname.trim());
  // What names the card when no person name does: its organization, else its first address.
  const standInText = organization.trim() || emails.map(e => e.address.trim()).find(Boolean) || "";
  const propertyFields: Record<string, unknown> = {
    name: [prefix, givenName, additionalName, surname, suffix, isOrg, isOrg ? organization : personNamed ? "" : standInText],
    nicknames: nickname,
    emails,
    phones,
    titles: [jobTitle, role],
    organizations: [organization, department],
    addresses,
    onlineServices,
    anniversaries,
    personalInfo: personalInfoEntries,
    keywords: [keywordsStr, categoryDraft],
    notes: note,
    speakToAs: [genderSex, genderIdentity],
    calendarUri: [calendarUri, freeBusyUri],
    freeBusyUri: [calendarUri, freeBusyUri],
    schedulingUri,
    addressBookIds: selectedBookId,
  };
  const [start] = useState<ContactFormStart>(() => restore?.start ?? {
    fields,
    propertyFields: JSON.stringify(propertyFields),
    rows: { emails, phones, addresses, onlineServices, anniversaries, personalInfoEntries, department },
    use: {
      nickname: !!nickname,
      nameDetails: !!(prefix || additionalName || suffix),
      workDetails: !!(department || role),
      note: !!note,
      categories: !!keywordsStr,
      org: isOrg,
      gender: !!(genderSex || genderIdentity),
      calendar: !!(calendarUri || schedulingUri || freeBusyUri),
    },
  });
  const initialRows = start.rows;
  // The fields the card uses as the form opens: they show without a click,
  // and stay while they are edited, even emptied.
  const initialUse = start.use;
  const dirty = fields !== start.fields || photoEdit.kind !== "unchanged";
  const footerRef = useBottomControls();
  // What the user asked for with the links under the fields, and "More fields".
  const [revealed, setRevealed] = useState<ReadonlySet<Revealable>>(() => restore?.revealed ?? new Set());
  const [moreOpen, setMoreOpen] = useState(restore?.moreOpen ?? false);
  const draft = useMemo<ContactFormDraft | null>(
    () => (dirty ? { fields, photo: photoEdit, revealed, moreOpen, start } : null),
    [dirty, fields, photoEdit, revealed, moreOpen, start],
  );
  useEffect(() => { onDraftChange?.(draft); }, [draft, onDraftChange]);
  // A field the form just showed takes the cursor once it is drawn.
  const focusAfter = useRef<string | null>(null);
  const setFocusField = (key: string) => { focusAfter.current = key; };
  useEffect(() => {
    const key = focusAfter.current;
    if (!key) return;
    focusAfter.current = null;
    document.getElementById(`${fieldIdBase}-${key}`)?.focus();
  });

  const handlePhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setPhotoError(t("photo_invalid"));
      return;
    }
    if (file.size > MAX_CONTACT_PHOTO_BYTES) {
      setPhotoError(t("photo_too_large"));
      return;
    }
    setPhotoError(null);
    setPhotoUploading(true);
    try {
      const { uri, mediaType } = await processImageFile(file);
      setPhotoEdit({ kind: "new", uri, mediaType });
    } catch {
      setPhotoError(t("photo_invalid"));
    } finally {
      setPhotoUploading(false);
    }
  };

  const handlePhotoRemove = () => {
    setPhotoEdit({ kind: "removed" });
    setPhotoError(null);
  };

  const validateEmail = (address: string): boolean => {
    if (!address.trim()) return true;
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address.trim());
  };

  const handleEmailBlur = (index: number, address: string) => {
    if (address.trim() && !validateEmail(address)) {
      setEmailErrors(prev => ({ ...prev, [index]: t("email_error_inline") }));
    } else {
      setEmailErrors(prev => {
        const next = { ...prev };
        delete next[index];
        return next;
      });
    }
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSaving || photoUploading) return;
    const unreadDate = invalidDateField(e.currentTarget);
    if (unreadDate) {
      unreadDate.focus();
      return;
    }
    setError(null);

    // An organization name identifies the card just as well as a personal name.
    const orgName = organization.trim();
    const hasPersonName = !!(givenName.trim() || surname.trim());
    // A card that came without a name (made from an address) can stay without one.
    const mayStayUnnamed = cameUnnamed && !!standInText;
    if (isOrg ? !orgName : (!hasPersonName && !orgName && !mayStayUnnamed)) {
      setError(t("name_required"));
      document.getElementById(fieldId(isOrg ? "organization-required" : "given_name"))?.focus();
      return;
    }

    const validEmails = emails.filter(e => e.address.trim());
    for (const entry of validEmails) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(entry.address.trim())) {
        setError(t("email_invalid"));
        return;
      }
    }

    type Email = NonNullable<ContactCard["emails"]>[string];
    type PhoneValue = NonNullable<ContactCard["phones"]>[string];
    const emailsMap = entriesToSave<EmailEntry, Email>(validEmails, initialRows.emails, contact?.emails, "e", (row, previous, before) => compact({
      ...previous,
      address: row.address.trim(),
      contexts: contextsToSave(row.context, previous?.contexts, before),
    }));

    const validPhones = phones.filter(p => p.number.trim());
    // The phone's features and label stay as stored until another type is
    // picked. A custom type saves the typed text as the phone's label.
    const phonesMap = entriesToSave<PhoneEntry, PhoneValue>(validPhones, initialRows.phones, contact?.phones, "p", (row, previous, before) => {
      const typeKept = !!before && before.feature === row.feature;
      const custom = row.feature === PHONE_LABEL;
      const labelKept = typeKept && (!custom || before.label === row.label);
      return compact({
        ...previous,
        number: row.number.trim(),
        contexts: contextsToSave(row.context, previous?.contexts, before),
        features: typeKept ? previous?.features : row.feature && !custom ? { [row.feature]: true } : undefined,
        label: labelKept ? previous?.label : custom ? row.label.trim() || undefined : undefined,
      });
    });

    // Emit JSContact-standard kinds (RFC 9553) so the JMAP server stores them losslessly.
    const nameComponents = [];
    if (!isOrg) {
      if (prefix.trim()) nameComponents.push({ kind: "title" as const, value: prefix.trim() });
      if (givenName.trim()) nameComponents.push({ kind: "given" as const, value: givenName.trim() });
      if (additionalName.trim()) nameComponents.push({ kind: "given2" as const, value: additionalName.trim() });
      if (surname.trim()) nameComponents.push({ kind: "surname" as const, value: surname.trim() });
      if (suffix.trim()) nameComponents.push({ kind: "generation" as const, value: suffix.trim() });
    }

    // Always set `name.full` (RFC 9553): the vCard FN property is derived from it,
    // and FN is mandatory (RFC 6350 §6.2.1) — strict CardDAV clients like Apple
    // Contacts silently drop cards without it (#430).
    const fullName = [prefix, givenName, additionalName, surname, suffix]
      .map(s => s.trim())
      .filter(Boolean)
      .join(" ");

    // Without personal name components, the organization or the first address
    // stands in, so servers and other clients have something to display.
    const nameValue: ContactCard["name"] = nameComponents.length > 0
      ? { components: nameComponents, isOrdered: true, full: fullName || undefined }
      : standInCardName(standInText);

    const firstOrg = Object.values(contact?.organizations ?? {})[0];
    const orgUnits = firstOrg && department === initialRows.department
      ? firstOrg.units
      : unitsToSave(firstOrg?.units, department.trim());
    const pronouns = firstEntryToSave(contact?.speakToAs?.pronouns, "p0", genderIdentity.trim() ? { pronouns: genderIdentity.trim() } : null);

    // An address the user didn't touch goes back as the card had it. An edited
    // one is rebuilt in its country's order ("Hauptstraße" + "1", then
    // postcode and city), keeping the parts the form doesn't show.
    const addressesMap = entriesToSave<AddressEntry, ContactAddress>(
      // An address the form can't show (only `full` text, a PO box) has empty
      // rows here; untouched, it stays.
      addresses.filter(a => a.street.trim() || a.locality.trim() || a.region.trim() || a.postcode.trim() || a.country.trim()
        || isUntouchedRow(a, initialRows.addresses, contact?.addresses)),
      initialRows.addresses, contact?.addresses, "a",
      (row, previous, before) => {
        const { components: previousComponents, full: _full, fullAddress: _fullAddress, street: _s, locality: _l, region: _r, postcode: _p, country: _c, ...kept } = previous ?? {};
        void _full; void _fullAddress; void _s; void _l; void _r; void _p; void _c;
        const countryCode = before && before.country === row.country
          ? previous?.countryCode
          : countryCodeFromName(row.country) ?? undefined;
        return compact({
          ...kept,
          components: partsToComponents(row, previousComponents ?? [], locale, countryCode),
          isOrdered: true,
          defaultSeparator: previous?.defaultSeparator ?? ", ",
          countryCode,
          contexts: contextsToSave(row.context, previous?.contexts, before),
        });
      },
    );

    const onlineServicesMap = entriesToSave<OnlineServiceEntry, ContactOnlineService>(
      onlineServices.filter(s => s.uri.trim()), initialRows.onlineServices, contact?.onlineServices, "os",
      (row, previous) => compact({
        ...previous,
        uri: row.uri.trim(),
        service: row.service.trim() || undefined,
        label: row.label.trim() || undefined,
      }),
    );

    const anniversariesMap = entriesToSave<AnniversaryEntry, ContactAnniversary>(
      anniversaries.filter(a => a.date.trim()), initialRows.anniversaries, contact?.anniversaries, "an",
      (row, previous) => ({ ...previous, date: stringToPartialDate(row.date.trim()), kind: row.kind }),
    );

    const personalInfoMap = entriesToSave<PersonalInfoEntry, ContactPersonalInfo>(
      personalInfoEntries.filter(p => p.value.trim()), initialRows.personalInfoEntries, contact?.personalInfo, "pi",
      (row, previous) => compact({
        ...previous,
        value: row.value.trim(),
        kind: row.kind,
        level: (row.level || undefined) as ContactPersonalInfo["level"],
      }),
    );

    // Blank categories (from iOS) aren't shown in the form, but stay on the card.
    const keywordsMap: Record<string, boolean> = blankContactKeywords(contact?.keywords);
    keywordsStr.split(",").map(k => k.trim()).filter(Boolean).forEach(k => {
      keywordsMap[k] = true;
    });
    // A typed category that matches an existing one takes its spelling.
    categoryDraft.split(",").map(k => k.trim()).filter(Boolean).forEach(k => {
      const existing = (allKeywords || []).find(kw => kw.toLowerCase() === k.toLowerCase());
      keywordsMap[existing ?? k] = true;
    });

    // Only send `kind` when this form owns the answer: switching a card between
    // person and organization. Leave other kinds (group, location, ...) untouched.
    const kindValue: ContactCard["kind"] | undefined =
      isOrg ? "org" : (contact?.kind === "org" ? "individual" : undefined);

    const data: Partial<ContactCard> = {
      name: nameValue,
      ...(kindValue ? { kind: kindValue } : {}),
      // The form edits the first nickname and organization and the first note with text; others stay.
      nicknames: firstEntryToSave(contact?.nicknames, "n0", nickname.trim() ? { name: nickname.trim() } : null),
      emails: Object.keys(emailsMap).length > 0 ? emailsMap : undefined,
      phones: Object.keys(phonesMap).length > 0 ? phonesMap : undefined,
      titles: titlesToSave(contact?.titles, jobTitle.trim(), role.trim()),
      organizations: firstEntryToSave(contact?.organizations, "o0", orgName || orgUnits?.length ? { name: orgName || undefined, units: orgUnits } : null),
      addresses: Object.keys(addressesMap).length > 0 ? addressesMap : undefined,
      onlineServices: Object.keys(onlineServicesMap).length > 0 ? onlineServicesMap : undefined,
      anniversaries: Object.keys(anniversariesMap).length > 0 ? anniversariesMap : undefined,
      personalInfo: Object.keys(personalInfoMap).length > 0 ? personalInfoMap : undefined,
      keywords: Object.keys(keywordsMap).length > 0 ? keywordsMap : undefined,
      notes: notesToSave(contact?.notes, note.trim()),
      speakToAs: (genderSex.trim() || pronouns)
        ? { ...contact?.speakToAs, grammaticalGender: genderSex.trim() || undefined, pronouns }
        : undefined,
      calendarUri: calendarUri.trim() || undefined,
      schedulingUri: schedulingUri.trim() || undefined,
      freeBusyUri: freeBusyUri.trim() || undefined,
      ...(selectedBookId ? { addressBookIds: { [selectedBookId]: true } } : {}),
    };

    // An existing card gets only what changed: every property left out stays
    // on the server exactly as it is.
    if (editedContact) {
      const before = JSON.parse(start.propertyFields) as Record<string, unknown>;
      for (const [property, value] of Object.entries(propertyFields)) {
        // A card without any name gets one with its first change.
        if (property === "name" && !editedContact.name?.full?.trim() && !editedContact.name?.components?.length) continue;
        if (JSON.stringify(value) === JSON.stringify(before[property])) delete data[property as keyof ContactCard];
      }
    }

    setIsSaving(true);
    try {
      // `media` goes out only when the photo changed. An update without it
      // keeps every entry on the server, while a map replaces them all, and
      // `null` deletes them. The other entries go back as the server has them
      // now: a data: URI on 0.16, a blobId on 1.0, which resolves it again. A
      // blobId from an older copy of the card, say of a logo changed
      // elsewhere since, makes 1.0 refuse the whole update ("The following
      // blobIds do not exist or are not accessible").
      let photoKey: string | undefined;
      if (photoEdit.kind === "new" || (photoEdit.kind === "removed" && initialPhotoKey)) {
        const current = editedContact && loadCurrentMedia ? await loadCurrentMedia().catch(() => null) : null;
        const known = editedContact?.media ?? {};
        const edited = mediaForPhotoEdit(current ? current.media ?? {} : known, known, initialPhotoKey, photoEdit);
        // Absent, not undefined: contactToWire sends an undefined key as null.
        data.media = edited.media as Record<string, ContactMedia>;
        photoKey = edited.photoKey;
      }
      await (photoKey ? onSave(data, { photoKey }) : onSave(data));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("save_failed"));
    } finally {
      setIsSaving(false);
    }
  };

  const previewName = (isOrg ? "" : [givenName, surname].filter(Boolean).join(" ").trim()) || organization.trim();
  const previewEmail = emails.find(e => e.address.trim())?.address.trim() || "";

  // What the form shows: the fields nearly every contact needs, the fields the
  // card already uses, and what the user asked for with the links under them.
  const showAll = moreOpen;
  const showNickname = showAll || revealed.has("nickname") || initialUse.nickname;
  const showNameDetails = showAll || initialUse.nameDetails;
  const showWorkDetails = showAll || initialUse.workDetails;
  const showAddresses = showAll || revealed.has("address") || addresses.length > 0;
  const showAnniversaries = showAll || revealed.has("birthday") || anniversaries.length > 0;
  const showNote = showAll || revealed.has("note") || initialUse.note;
  const showCategories = showAll || initialUse.categories;
  const showType = showAll || initialUse.org;
  const showMoreLists = showAll || emails.length > 1 || phones.length > 1;
  const showPhoneContext = showAll || initialRows.phones.some(p => !!p.context);
  const reveal = (what: Revealable, focus: string) => {
    setRevealed(prev => new Set(prev).add(what));
    if (what === "address" && addresses.length === 0) setAddresses([{ street: "", locality: "", region: "", postcode: "", country: "", context: "" }]);
    if (what === "birthday" && !anniversaries.some(a => a.kind === "birth")) setAnniversaries([...anniversaries, { date: "", kind: "birth" }]);
    setFocusField(focus);
  };
  const links: { what: Revealable; label: string; shown: boolean; focus: string }[] = [
    { what: "address", label: t("address"), shown: showAddresses, focus: "street-0" },
    { what: "birthday", label: t("anniversary_birth"), shown: showAnniversaries, focus: `anniversary-${anniversaries.length}` },
    { what: "note", label: t("note"), shown: showNote, focus: "note" },
    { what: "nickname", label: t("nickname"), shown: showNickname, focus: isOrg ? "nickname" : "nickname-1" },
  ];
  const openLinks = links.filter(l => !l.shown);

  const close = (
    <IconButton label={t("close")} onClick={onCancel}>
      <X />
    </IconButton>
  );
  const fieldLabel = (key: string, text: React.ReactNode) => (
    <label htmlFor={fieldId(key)} className="text-xs text-muted-foreground mb-1 block">{text}</label>
  );
  const contextOptions = (stored: string | undefined) => (
    <>
      <option value="">{t("phone_type")}</option>
      <option value="work">{t("context_work")}</option>
      <option value="private">{tx("context_private")}</option>
      {storedOption(stored, CONTEXTS)}
    </>
  );
  const addLink = (label: string, onClick: () => void) => (
    <Button type="button" variant="ghost" size="sm" onClick={onClick} className="-ms-3 gap-1.5 font-normal text-primary hover:text-primary">
      <Plus className="w-4 h-4" />
      {label}
    </Button>
  );

  return (
    // The app checks the fields itself and says what is wrong inline; the
    // browser's own bubble covered that message.
    <form onSubmit={handleSubmit} noValidate className="flex flex-col h-full bg-background">
      <div ref={setHeader} data-window-top-row="" className={PANE_HEAD_CLASS}>
        {closeFirst && close}
        <h2 className={PANE_HEAD_TITLE_CLASS}>
          {isEditing ? t("edit_title") : t("create_title")}
        </h2>
        {!closeFirst && close}
      </div>

      {/* Native disabled semantics cover fields, row actions and open category menus. */}
      <fieldset disabled={isSaving} className="flex-1 min-w-0 overflow-y-auto">
        <div className="@container px-6 py-6 max-w-3xl space-y-5">
          {error && !nameMissing && (
            <div role="alert" className="text-sm text-destructive bg-destructive/10 px-3 py-2 rounded-md">
              {error}
            </div>
          )}

          {/* The photo: a quiet circle and a link until there is one. */}
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => photoInputRef.current?.click()}
              disabled={photoUploading}
              className="relative group shrink-0 rounded-full focus:outline-hidden disabled:opacity-60"
              title={previewPhoto ? t("change_photo") : t("upload_photo")}
              // The link beside it is the named control; the circle is a larger target for the pointer.
              tabIndex={-1}
              aria-hidden="true"
              data-testid="contact-photo-button"
            >
              {previewPhoto ? (
                <>
                  <Avatar name={previewName || undefined} email={previewEmail || undefined} contactPhoto={previewPhoto} size="lg" className="!w-16 !h-16 !text-xl" />
                  <span aria-hidden="true" className="absolute inset-0 rounded-full bg-black/55 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity">
                    <Camera className="w-5 h-5" />
                  </span>
                </>
              ) : (
                <span aria-hidden="true" className="flex w-16 h-16 items-center justify-center rounded-full bg-muted text-muted-foreground group-hover:text-foreground transition-colors">
                  <Camera className="w-6 h-6" />
                </span>
              )}
              <input
                ref={photoInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handlePhotoSelect}
              />
            </button>
            <div className="flex flex-col items-start gap-0.5 min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-1">
                <Button type="button" variant="ghost" size="sm" onClick={() => photoInputRef.current?.click()} disabled={photoUploading} className="-ms-3 font-medium text-primary hover:text-primary">
                  {previewPhoto ? t("change_photo") : t("upload_photo")}
                </Button>
                {previewPhoto && (
                  <Button type="button" variant="ghost" size="sm" onClick={handlePhotoRemove} className="font-normal text-muted-foreground hover:text-destructive">
                    {t("remove_photo")}
                  </Button>
                )}
              </div>
              {photoError && (
                <p role="alert" className="text-xs text-destructive">{photoError}</p>
              )}
            </div>
          </div>

          {showType && (
            <div className="flex items-center gap-3">
              <span className="text-xs text-muted-foreground">{t("contact_type")}</span>
              <div role="radiogroup" aria-label={t("contact_type")} className="inline-flex gap-0.5 rounded-md border border-input p-0.5">
                {[
                  { org: false, label: t("type_person"), icon: User },
                  { org: true, label: t("type_organization"), icon: Building },
                ].map(({ org, label, icon: Icon }) => (
                  <button
                    key={label}
                    type="button"
                    role="radio"
                    aria-checked={isOrg === org}
                    onClick={() => setIsOrg(org)}
                    className={cn(
                      "flex items-center gap-1.5 px-2.5 py-1 text-xs rounded transition-colors",
                      isOrg === org
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* The name: first and last, or the organization's. */}
          {isOrg ? (
            <div className="grid grid-cols-1 @md:grid-cols-2 gap-3">
              <div>
                {fieldLabel("organization-required", <>{t("organization")} <span className="text-destructive" aria-hidden="true">*</span></>)}
                <Input id={fieldId("organization-required")} aria-required value={organization} onChange={(e) => setOrganization(e.target.value)} placeholder={t("organization_placeholder")} autoFocus />
              </div>
              {showNickname && (
                <div>
                  {fieldLabel("nickname", t("nickname"))}
                  <Input id={fieldId("nickname")} value={nickname} onChange={(e) => setNickname(e.target.value)} placeholder={t("nickname_placeholder")} />
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {showNameDetails && (
                <div className="grid grid-cols-2 @md:grid-cols-3 gap-3">
                  <div>
                    {fieldLabel("prefix", t("prefix"))}
                    <Input id={fieldId("prefix")} value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder={t("prefix_placeholder")} />
                  </div>
                  <div>
                    {fieldLabel("middle_name", t("middle_name"))}
                    <Input id={fieldId("middle_name")} value={additionalName} onChange={(e) => setAdditionalName(e.target.value)} placeholder={t("middle_name")} />
                  </div>
                  <div>
                    {fieldLabel("suffix", t("suffix"))}
                    <Input id={fieldId("suffix")} value={suffix} onChange={(e) => setSuffix(e.target.value)} placeholder={t("suffix_placeholder")} />
                  </div>
                </div>
              )}
              <div className="grid grid-cols-1 @md:grid-cols-2 gap-3">
                <div>
                  {fieldLabel("given_name", t("given_name"))}
                  <Input id={fieldId("given_name")} value={givenName} onChange={(e) => { setGivenName(e.target.value); if (nameMissing) setError(null); }} placeholder={t("given_name")} autoFocus aria-invalid={nameMissing || undefined} aria-describedby={nameMissing ? fieldId("name-hint") : undefined} className={cn(nameMissing && "border-destructive focus-visible:border-destructive")} />
                </div>
                <div>
                  {fieldLabel("surname", t("surname"))}
                  <Input id={fieldId("surname")} value={surname} onChange={(e) => { setSurname(e.target.value); if (nameMissing) setError(null); }} placeholder={t("surname")} aria-invalid={nameMissing || undefined} aria-describedby={nameMissing ? fieldId("name-hint") : undefined} className={cn(nameMissing && "border-destructive focus-visible:border-destructive")} />
                </div>
              </div>
              {/* Either name is enough (or an organization): said when neither is there. */}
              {nameMissing && (
                <p id={fieldId("name-hint")} role="alert" className="text-xs text-destructive">{t("name_required")}</p>
              )}
              {showNickname && (
                <div className="@md:w-1/2 @md:pe-1.5">
                  {fieldLabel("nickname-1", t("nickname"))}
                  <Input id={fieldId("nickname-1")} value={nickname} onChange={(e) => setNickname(e.target.value)} placeholder={t("nickname_placeholder")} />
                </div>
              )}
            </div>
          )}

          {/* Email: the address with its type beside it. */}
          <div>
            {fieldLabel("email-0", t("email"))}
            <div className="space-y-2">
              {emails.map((entry, i) => (
                <div key={i}>
                  <div className="flex items-center gap-2">
                    <Input
                      id={fieldId(`email-${i}`)}
                      type="email"
                      inputMode="email"
                      value={entry.address}
                      onChange={(e) => {
                        const next = [...emails];
                        next[i] = { ...next[i], address: e.target.value };
                        setEmails(next);
                        if (emailErrors[i]) {
                          setEmailErrors(prev => { const n = { ...prev }; delete n[i]; return n; });
                        }
                      }}
                      onBlur={() => handleEmailBlur(i, entry.address)}
                      placeholder={t("email_placeholder")}
                      aria-label={i > 0 ? t("email") : undefined}
                      aria-invalid={emailErrors[i] ? true : undefined}
                      aria-describedby={emailErrors[i] ? fieldId(`email-error-${i}`) : undefined}
                      className={cn("min-w-0 flex-1", emailErrors[i] && "border-destructive focus-visible:border-destructive")}
                    />
                    <Select
                      value={entry.context}
                      onChange={(e) => {
                        const next = [...emails];
                        next[i] = { ...next[i], context: e.target.value as EmailEntry["context"] };
                        setEmails(next);
                      }}
                      aria-label={t("context_label")}
                      className="w-28 shrink-0"
                    >
                      {contextOptions(entry.key ? initialRows.emails.find(r => r.key === entry.key)?.context : undefined)}
                    </Select>
                    {emails.length > 1 && (
                      <IconButton label={t("remove_entry")} onClick={() => setEmails(emails.filter((_, j) => j !== i))} className="shrink-0">
                        <X />
                      </IconButton>
                    )}
                  </div>
                  {emailErrors[i] && (
                    <p id={fieldId(`email-error-${i}`)} role="alert" className="text-xs text-destructive mt-1">{emailErrors[i]}</p>
                  )}
                </div>
              ))}
              {showMoreLists && addLink(t("add_email"), () => { setEmails([...emails, { address: "", context: "" }]); setFocusField(`email-${emails.length}`); })}
            </div>
          </div>

          {/* Phone: the number with its type beside it. */}
          <div>
            {fieldLabel("phone-0", t("phone"))}
            <div className="space-y-2">
              {phones.map((entry, i) => {
                // A type or context the card had that the selects don't offer stays offered, as stored.
                const initialPhone = entry.key ? initialRows.phones.find(r => r.key === entry.key) : undefined;
                return (
                  <div key={i} className="flex flex-wrap @md:flex-nowrap items-center gap-2">
                    <Input
                      id={fieldId(`phone-${i}`)}
                      type="tel"
                      inputMode="tel"
                      value={entry.number}
                      onChange={(e) => {
                        const next = [...phones];
                        next[i] = { ...next[i], number: e.target.value };
                        setPhones(next);
                      }}
                      placeholder={t("phone_placeholder")}
                      aria-label={i > 0 ? t("phone") : undefined}
                      className="min-w-0 flex-1 basis-40"
                    />
                    <Select
                      value={entry.feature}
                      onChange={(e) => {
                        const next = [...phones];
                        next[i] = { ...next[i], feature: e.target.value as PhoneEntry["feature"] };
                        setPhones(next);
                      }}
                      className="w-28 shrink-0"
                      aria-label={t("phone_type")}
                    >
                      <option value="">{t("phone_type")}</option>
                      <option value="voice">{tx("phone_voice")}</option>
                      <option value="mobile">{t("phone_cell")}</option>
                      <option value="fax">{t("phone_fax")}</option>
                      <option value="pager">{t("phone_pager")}</option>
                      <option value="video">{t("phone_video")}</option>
                      <option value="text">{t("phone_text")}</option>
                      <option value={PHONE_LABEL}>{t("phone_custom")}</option>
                      {storedOption(initialPhone?.feature, PHONE_FEATURES)}
                    </Select>
                    {entry.feature === PHONE_LABEL && (
                      <Input
                        value={entry.label}
                        onChange={(e) => {
                          const next = [...phones];
                          next[i] = { ...next[i], label: e.target.value };
                          setPhones(next);
                        }}
                        placeholder={t("phone_custom_placeholder")}
                        aria-label={t("phone_custom_label")}
                        className="w-32"
                      />
                    )}
                    {showPhoneContext && (
                      <Select
                        value={entry.context}
                        onChange={(e) => {
                          const next = [...phones];
                          next[i] = { ...next[i], context: e.target.value as PhoneEntry["context"] };
                          setPhones(next);
                        }}
                        aria-label={t("context_label")}
                        className="w-28 shrink-0"
                      >
                        {contextOptions(initialPhone?.context)}
                      </Select>
                    )}
                    {phones.length > 1 && (
                      <IconButton label={t("remove_entry")} onClick={() => setPhones(phones.filter((_, j) => j !== i))} className="shrink-0">
                        <X />
                      </IconButton>
                    )}
                  </div>
                );
              })}
              {showMoreLists && addLink(t("add_phone"), () => { setPhones([...phones, { number: "", context: "", feature: "", label: "" }]); setFocusField(`phone-${phones.length}`); })}
            </div>
          </div>

          {/* Work: the organization (unless it is the card's name) and the job title. */}
          <div className="grid grid-cols-1 @md:grid-cols-2 gap-3">
            {!isOrg && (
              <div>
                {fieldLabel("organization", t("organization"))}
                <OrganizationInput
                  id={fieldId("organization")}
                  value={organization}
                  onChange={setOrganization}
                  names={allOrganizations ?? []}
                  placeholder={t("organization_placeholder")}
                />
              </div>
            )}
            <div>
              {fieldLabel("job_title", t("job_title"))}
              <Input id={fieldId("job_title")} value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} placeholder={t("job_title_placeholder")} />
            </div>
            {showWorkDetails && (
              <>
                <div>
                  {fieldLabel("department", t("department"))}
                  <Input id={fieldId("department")} value={department} onChange={(e) => setDepartment(e.target.value)} placeholder={t("department_placeholder")} />
                </div>
                <div>
                  {fieldLabel("role", t("role"))}
                  <Input id={fieldId("role")} value={role} onChange={(e) => setRole(e.target.value)} placeholder={t("role_placeholder")} />
                </div>
              </>
            )}
          </div>

          {showAddresses && (
            <div className="space-y-4" data-testid="contact-form-addresses">
              {addresses.map((addr, i) => {
                const set = (name: keyof Omit<AddressEntry, "key">) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
                  const n = [...addresses];
                  n[i] = { ...n[i], [name]: e.target.value };
                  setAddresses(n);
                };
                const original = addr.key ? contact?.addresses?.[addr.key] : undefined;
                const initialCountry = addr.key ? initialRows.addresses.find(a => a.key === addr.key)?.country : undefined;
                const style: AddressStyle = addressStyle(addr.country, initialCountry === addr.country ? original?.countryCode : null, locale);
                const field = (name: "locality" | "region" | "postcode", label: string, className?: string) => (
                  <Input key={name} value={addr[name]} onChange={set(name)} placeholder={label} aria-label={label} className={className} />
                );
                const country = <Input key="country" value={addr.country} onChange={set("country")} placeholder={t("country")} aria-label={t("country")} />;
                const context = (
                  <Select key="context" value={addr.context} onChange={set("context")} aria-label={t("context_label")}>
                    {contextOptions(addr.key ? initialRows.addresses.find(a => a.key === addr.key)?.context : undefined)}
                  </Select>
                );
                return (
                  <div key={addr.key ?? `new-${i}`} data-address-layout={style.town} className="space-y-2">
                    <div className="flex items-center justify-between -mb-1">
                      {fieldLabel(`street-${i}`, t("address"))}
                      <IconButton label={t("remove_entry")} onClick={() => setAddresses(addresses.filter((_, j) => j !== i))} className="-me-2 -mt-1">
                        <X />
                      </IconButton>
                    </div>
                    {/* Street and house number in one field, in the order the country writes them. */}
                    <Input id={fieldId(`street-${i}`)} value={addr.street} onChange={set("street")} placeholder={t("street")} aria-label={t("street")} />
                    {style.town === "postcode-city" ? (
                      <>
                        <div className="grid grid-cols-3 gap-2">
                          {field("postcode", t("postcode"))}
                          {field("locality", t("city"), "col-span-2")}
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          {field("region", t("region"))}
                          {country}
                          {context}
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="grid grid-cols-2 gap-2">
                          {field("locality", t("city"))}
                          {field("region", t("region"))}
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          {field("postcode", t("postcode"))}
                          {country}
                          {context}
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
              {addLink(t("add_address"), () => { setAddresses([...addresses, { street: "", locality: "", region: "", postcode: "", country: "", context: "" }]); setFocusField(`street-${addresses.length}`); })}
            </div>
          )}

          {showAnniversaries && (
            <div>
              {fieldLabel("anniversary-0", t("anniversaries"))}
              <div className="space-y-2">
                {anniversaries.map((ann, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <DateField
                      id={fieldId(`anniversary-${i}`)}
                      value={ann.date}
                      onChange={(date) => { const n = [...anniversaries]; n[i] = { ...n[i], date }; setAnniversaries(n); }}
                      aria-label={t("anniversary_date")}
                      className="flex-1"
                    />
                    <Select
                      value={ann.kind}
                      onChange={(e) => { const n = [...anniversaries]; n[i] = { ...n[i], kind: e.target.value as AnniversaryEntry["kind"] }; setAnniversaries(n); }}
                      aria-label={t("anniversary_kind")}
                    >
                      <option value="birth">{t("anniversary_birth")}</option>
                      <option value="wedding">{t("anniversary_wedding")}</option>
                      <option value="death">{t("anniversary_death")}</option>
                      <option value="other">{t("anniversary_other")}</option>
                    </Select>
                    <IconButton label={t("remove_entry")} onClick={() => setAnniversaries(anniversaries.filter((_, j) => j !== i))} className="shrink-0">
                      <X />
                    </IconButton>
                  </div>
                ))}
                {addLink(t("add_anniversary"), () => { setAnniversaries([...anniversaries, { date: "", kind: anniversaries.length === 0 ? "birth" : "other" }]); setFocusField(`anniversary-${anniversaries.length}`); })}
              </div>
            </div>
          )}

          {showNote && (
            <div>
              {fieldLabel("note", t("note"))}
              <textarea
                id={fieldId("note")}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={t("note_placeholder")}
                className="w-full min-h-[100px] rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground resize-y outline-none"
              />
            </div>
          )}

          {showCategories && (
            <div>
              <span className="text-xs text-muted-foreground mb-1 block">{t("categories")}</span>
              <CategoryComboBox
                keywordsStr={keywordsStr}
                onChange={setKeywordsStr}
                inputValue={categoryDraft}
                onInputChange={setCategoryDraft}
                allKeywords={allKeywords || []}
                placeholder={t("categories_placeholder")}
                hint={t("categories_hint")}
                addLabel={t("category_add")}
              />
            </div>
          )}

          {(showAll || onlineServices.length > 0) && (
            <div>
              <span className="text-xs text-muted-foreground mb-1 block">{t("online_services")}</span>
              <div className="space-y-2">
                {onlineServices.map((svc, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <Input
                      value={svc.uri}
                      onChange={(e) => { const n = [...onlineServices]; n[i] = { ...n[i], uri: e.target.value }; setOnlineServices(n); }}
                      placeholder={t("url_placeholder")}
                      aria-label={t("online_service_url")}
                      className="flex-1"
                    />
                    <Input
                      value={svc.service}
                      onChange={(e) => { const n = [...onlineServices]; n[i] = { ...n[i], service: e.target.value }; setOnlineServices(n); }}
                      placeholder={t("service_placeholder")}
                      aria-label={t("service_placeholder")}
                      className="w-28"
                    />
                    <IconButton label={t("remove_entry")} onClick={() => setOnlineServices(onlineServices.filter((_, j) => j !== i))} className="shrink-0">
                      <X />
                    </IconButton>
                  </div>
                ))}
                {addLink(t("add_online_service"), () => setOnlineServices([...onlineServices, { uri: "", service: "", label: "" }]))}
              </div>
            </div>
          )}

          {(showAll || personalInfoEntries.length > 0) && (
            <div>
              <span className="text-xs text-muted-foreground mb-1 block">{t("personal_info")}</span>
              <div className="space-y-2">
                {personalInfoEntries.map((pi, i) => (
                  <div key={i} className="flex flex-wrap @md:flex-nowrap items-center gap-2">
                    <Input
                      value={pi.value}
                      onChange={(e) => { const n = [...personalInfoEntries]; n[i] = { ...n[i], value: e.target.value }; setPersonalInfoEntries(n); }}
                      placeholder={t("personal_info_placeholder")}
                      aria-label={t("personal_info")}
                      className="min-w-0 flex-1 basis-40"
                    />
                    <Select
                      value={pi.kind}
                      onChange={(e) => { const n = [...personalInfoEntries]; n[i] = { ...n[i], kind: e.target.value as PersonalInfoEntry["kind"] }; setPersonalInfoEntries(n); }}
                      aria-label={t("personal_info_kind")}
                    >
                      <option value="expertise">{t("personal_expertise")}</option>
                      <option value="hobby">{t("personal_hobby")}</option>
                      <option value="interest">{t("personal_interest")}</option>
                      <option value="other">{t("personal_other")}</option>
                    </Select>
                    <Select
                      value={pi.level}
                      onChange={(e) => { const n = [...personalInfoEntries]; n[i] = { ...n[i], level: e.target.value as PersonalInfoEntry["level"] }; setPersonalInfoEntries(n); }}
                      aria-label={t("level")}
                    >
                      <option value="">{t("level")}</option>
                      <option value="high">{t("level_high")}</option>
                      <option value="medium">{t("level_medium")}</option>
                      <option value="low">{t("level_low")}</option>
                    </Select>
                    <IconButton label={t("remove_entry")} onClick={() => setPersonalInfoEntries(personalInfoEntries.filter((_, j) => j !== i))} className="shrink-0">
                      <X />
                    </IconButton>
                  </div>
                ))}
                {addLink(t("add_personal_info"), () => setPersonalInfoEntries([...personalInfoEntries, { value: "", kind: "hobby", level: "" }]))}
              </div>
            </div>
          )}

          {(showAll || initialUse.gender) && (
            <div className="grid grid-cols-1 @md:grid-cols-2 gap-3">
              <div>
                {fieldLabel("gender_sex", t("gender_sex"))}
                <Select id={fieldId("gender_sex")} value={genderSex} onChange={(e) => setGenderSex(e.target.value)} className="w-full">
                  <option value="">-</option>
                  <option value="masculine">{t("gender_male")}</option>
                  <option value="feminine">{t("gender_female")}</option>
                  <option value="other">{t("gender_other")}</option>
                  <option value="none">{t("gender_none")}</option>
                  <option value="unknown">{t("gender_unknown")}</option>
                </Select>
              </div>
              <div>
                {fieldLabel("gender_identity", t("gender_identity"))}
                <Input id={fieldId("gender_identity")} value={genderIdentity} onChange={(e) => setGenderIdentity(e.target.value)} placeholder={t("gender_identity_placeholder")} />
              </div>
            </div>
          )}

          {(showAll || initialUse.calendar) && (
            <div className="space-y-3">
              <div>
                {fieldLabel("calendar_uri", t("calendar_uri"))}
                <Input id={fieldId("calendar_uri")} value={calendarUri} onChange={(e) => setCalendarUri(e.target.value)} placeholder="https://..." />
              </div>
              <div>
                {fieldLabel("scheduling_uri", t("scheduling_uri"))}
                <Input id={fieldId("scheduling_uri")} value={schedulingUri} onChange={(e) => setSchedulingUri(e.target.value)} placeholder="https://..." />
              </div>
              <div>
                {fieldLabel("freebusy_uri", t("freebusy_uri"))}
                <Input id={fieldId("freebusy_uri")} value={freeBusyUri} onChange={(e) => setFreeBusyUri(e.target.value)} placeholder="https://..." />
              </div>
            </div>
          )}

          {/* What the form doesn't show yet, one click away. */}
          {(!showAll || openLinks.length > 0) && (
            <div className="flex flex-wrap items-center gap-x-1 gap-y-1 -ms-3" data-testid="contact-form-more">
              {openLinks.map((link) => (
                <Button key={link.what} type="button" variant="ghost" size="sm" onClick={() => reveal(link.what, link.focus)} className="gap-1.5 font-normal text-primary hover:text-primary">
                  <Plus className="w-4 h-4" />
                  {link.label}
                </Button>
              ))}
              {!showAll && (
                <Button type="button" variant="ghost" size="sm" onClick={() => setMoreOpen(true)} aria-expanded={false} className="gap-1.5 font-normal text-primary hover:text-primary">
                  <Plus className="w-4 h-4" />
                  {tx("more_fields")}
                </Button>
              )}
            </div>
          )}
        </div>
      </fieldset>

      {/* Where to save beside Save; toasts sit above Save and Cancel, not on them. */}
      <div ref={footerRef} className="flex flex-wrap items-center justify-end gap-x-2 gap-y-3 px-6 py-4 border-t border-border flex-shrink-0">
        {addressBooks && addressBooks.length > 1 && (
          <div className="flex min-w-0 flex-1 items-center gap-2 basis-full sm:basis-auto">
            <label htmlFor={fieldId("address_book")} className="shrink-0 text-sm text-muted-foreground">{t("save_to")}</label>
            <Select id={fieldId("address_book")} value={selectedBookId} onChange={(e) => setSelectedBookId(e.target.value)} disabled={isSaving} className="min-w-0 max-w-[16rem] flex-1 sm:flex-none">
              <option value="">{t("select_address_book")}</option>
              {/* Under each account's address with several (pim-p2-3). A shared book says whose it is, unless its name already does. */}
              <AccountGroupedOptions
                items={addressBooks}
                label={(book) => (book.isShared && book.accountName && !shownName.addressBook(book).includes(book.accountName) ? `${shownName.addressBook(book)} (${book.accountName})` : shownName.addressBook(book))}
              />
            </Select>
          </div>
        )}
        <Button type="button" variant="outline" onClick={onCancel} disabled={isSaving}>
          {t("cancel")}
        </Button>
        {/* A photo read/resize must finish before its value can be submitted. */}
        <Button type="submit" disabled={isSaving || photoUploading}>
          {isSaving ? (isEditing ? t("updating") : t("creating")) : t("save")}
        </Button>
      </div>
    </form>
  );
}

