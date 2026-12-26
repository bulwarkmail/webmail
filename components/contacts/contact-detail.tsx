"use client";

import { useEffect, useRef, useMemo, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { contactDateParts, formatContactDate } from "@/lib/contact-dates";
import { Mail, Phone, Building, MapPin, StickyNote, Pencil, Users, UsersGroup, Copy, Globe, Cake, KeyRound, Briefcase, Heart, Languages, Calendar, UserCircle, MoreVertical, Printer, X } from "@/components/icons";
import { copyWithToast } from "@/lib/clipboard";
import { Avatar } from "@/components/ui/avatar";
import { MailtoLink } from "@/components/ui/mailto-link";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { formatAddressLines } from "@/lib/address-format";
import type { ContactCard, AnniversaryDate } from "@/lib/jmap/types";
import { getContactDisplayName, getContactPrimaryEmail, getContactPhotoRef, useContactStore } from "@/stores/contact-store";
import { findRelatedContact, looksLikeCardUid } from "@/lib/contact-related";
import { ContactActivity } from "./contact-activity";
import { useSettingsStore } from "@/stores/settings-store";
import { ContactContextMenu } from "./contact-context-menu";
import { useContextMenu } from "@/hooks/use-context-menu";
import { ToolbarButton } from "@/components/ui/toolbar";
import { usePluginSlotOffers } from "@/hooks/use-plugin-slot-offers";
import { PluginSlot } from "@/components/plugins/plugin-slot";
import { contactHooks } from "@/lib/plugin-hooks";
import { contactToView } from "@/lib/plugin-projection";
import { gateLinkClick } from "@/lib/plugin-hook-result";
import { contactKeywordNames } from "@/lib/contacts/keywords";
import { genderText } from "@/lib/contacts/gender";
import { groupsOfContact } from "@/lib/contacts/merge";

interface ContactDetailProps {
  contact: ContactCard | null;
  onEdit: () => void;
  onDelete: () => void;
  /** Draws the header's buttons, or what is asked in their place. */
  placeQuestion?: (buttons: ReactNode, className: string) => ReactNode;
  onAddToGroup?: () => void;
  /** "Merge with…" in the ⋮. */
  onMergeWith?: () => void;
  /** "Copy to new contact" in the ⋮. */
  onCopyToNew?: () => void;
  /** Move to another address book; undefined where there is none to move to. */
  onMoveTo?: () => void;
  /** Compose an email to this contact in the app (no OS mailto handoff). */
  onCompose?: () => void;
  /** Print the contact on a sheet of its own. */
  onPrint?: () => void;
  /** Show another contact: a related contact's name leads to its card. */
  onOpenContact?: (contactId: string) => void;
  /** Show a group the contact is in, as its name in the sidebar does. */
  onOpenGroup?: (groupId: string) => void;
  /** Take an entry out of Related Contacts; offered for one that names no card. */
  onRemoveRelated?: (key: string) => void;
  isMobile?: boolean;
  /** In an address book shared read-only: no Edit, Move or Delete. */
  readOnly?: boolean;
}

// Contexts and phone features the contact form offers, shown with the same
// labels here. Anything else (custom vCard types) is shown as stored. The
// standard's "private" reads "Home" and "voice" reads "Phone" (#pim-19).
const CONTEXT_LABEL_KEYS: Record<string, string> = {
  work: "form.context_work",
  private: "ux_pim_contact.context_private",
};

const PHONE_FEATURE_LABEL_KEYS: Record<string, string> = {
  voice: "ux_pim_contact.phone_voice",
  cell: "form.phone_cell",
  mobile: "form.phone_cell",
  fax: "form.phone_fax",
  pager: "form.phone_pager",
  video: "form.phone_video",
  text: "form.phone_text",
};

// "voice" is left out: the row's phone icon already says it ("Work", not
// "Work · Phone"). A phone with nothing else falls back to "Phone".
function formatPhoneFeatures(features: Record<string, boolean> | undefined, label: (key: string) => string): string {
  if (!features) return "";
  return Object.keys(features).filter(k => features[k] && k !== "voice").map(label).join(", ");
}

function getCompletedYears(dateInput: AnniversaryDate): number | null {
  const { year, month, day } = contactDateParts(dateInput);
  if (!year) return null;
  const now = new Date();
  let years = now.getFullYear() - year;
  const m = month ?? 1;
  const d = day ?? 1;
  const nowM = now.getMonth() + 1;
  const nowD = now.getDate();
  if (nowM < m || (nowM === m && nowD < d)) years -= 1;
  if (years < 0) return null;
  return years;
}


export function ContactDetail({ contact, onEdit, onDelete, placeQuestion = (buttons) => buttons, onAddToGroup, onMergeWith, onCopyToNew, onMoveTo, onCompose, onPrint, onOpenContact, onOpenGroup, onRemoveRelated, isMobile, readOnly = false }: ContactDetailProps) {
  // Related contacts are stored by uid and shown by name (#1578).
  const loadedContacts = useContactStore((s) => s.contacts);
  // Until the list is in, a uid no loaded card has may still be a contact.
  const relatedResolvable = useContactStore((s) => s.contactsLoaded || !s.supportsSync);
  const t = useTranslations("contacts");
  const tRoot = useTranslations();
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const dateLocale = useSettingsStore((s) => s.dateLocale);
  // The ⋮ shows the contact's menu, the one right-click shows in the list (R6).
  const moreMenu = useContextMenu<ContactCard>();
  const label = (labelKey: string) => (labelKey.startsWith("ux_pim_contact.") ? tRoot(labelKey) : t(labelKey));
  const contextLabel = (key: string) => (CONTEXT_LABEL_KEYS[key] ? label(CONTEXT_LABEL_KEYS[key]) : key);
  const featureLabel = (key: string) => (PHONE_FEATURE_LABEL_KEYS[key] ? label(PHONE_FEATURE_LABEL_KEYS[key]) : key);

  const cryptoKeys = contact?.cryptoKeys ? Object.values(contact.cryptoKeys) : [];
  const hasCryptoKeysSlotOffers = usePluginSlotOffers('contact-cryptokeys').length > 0;
  const pluginContactProps = useMemo(() => (contact ? { contact: contactToView(contact) } : null), [contact]);

  // Tell plugins once per contact shown here, not on every edit of that card.
  const latestContact = useRef(contact);
  useEffect(() => { latestContact.current = contact; });
  const openedId = contact?.id;
  useEffect(() => {
    const opened = latestContact.current;
    if (!openedId || !opened) return;
    void contactHooks.onContactOpen.emit(contactToView(opened));
  }, [openedId]);

  if (!contact) {
    return (
      <div className={"relative flex flex-col items-center justify-center h-full text-muted-foreground"}>
        {/* The window's controls lie over this end, and its empty top is something to drag by. */}
        <div aria-hidden="true" data-window-top-row="" className="absolute inset-x-0 top-0 h-14" />
        <Users className="w-12 h-12 mb-4 opacity-20" stroke={1.5} />
        <p className="text-sm">{t("detail.no_contact_selected")}</p>
      </div>
    );
  }

  const name = getContactDisplayName(contact);
  const email = getContactPrimaryEmail(contact);
  const photo = getContactPhotoRef(contact) ?? null;
  const phone = contact.phones ? Object.values(contact.phones)[0]?.number : undefined;

  const emails = contact.emails ? Object.values(contact.emails) : [];
  const phones = contact.phones ? Object.values(contact.phones) : [];
  const orgs = contact.organizations ? Object.values(contact.organizations) : [];
  const addresses = contact.addresses ? Object.values(contact.addresses) : [];
  const notes = contact.notes ? Object.values(contact.notes) : [];
  const titles = contact.titles ? Object.values(contact.titles) : [];
  const jobTitles = titles.filter(t => t.kind !== "role");
  const onlineServices = contact.onlineServices ? Object.values(contact.onlineServices) : [];
  const anniversaries = contact.anniversaries ? Object.values(contact.anniversaries) : [];
  const keywords = contactKeywordNames(contact.keywords);
  const memberOf = contact.kind === "group" ? [] : groupsOfContact(loadedContacts.filter((c) => c.kind === "group"), contact)
    .sort((a, b) => getContactDisplayName(a).localeCompare(getContactDisplayName(b), locale));

  const relatedTo = contact.relatedTo ? Object.entries(contact.relatedTo) : [];
  const preferredLanguages = contact.preferredLanguages ? Object.values(contact.preferredLanguages) : [];
  const personalInfo = contact.personalInfo ? Object.values(contact.personalInfo) : [];
  const nicknames = contact.nicknames ? Object.values(contact.nicknames) : [];

  const hasNickname = nicknames.length > 0;
  const titleLine = jobTitles.length > 0 ? jobTitles.map(t => t.name).join(", ") : undefined;
  // On an organization card the org name is already the heading; don't repeat it.
  const orgName = orgs[0]?.name;
  const subtitleParts = [titleLine, orgName === name ? undefined : orgName].filter(Boolean) as string[];
  const hasContactDetails = emails.length > 0 || phones.length > 0 || addresses.length > 0 || onlineServices.length > 0;
  const hasWork = titles.length > 0 || orgs.length > 0;
  const hasGender = !!(contact.speakToAs && (contact.speakToAs.grammaticalGender || contact.speakToAs.pronouns));
  const hasPersonal = anniversaries.length > 0 || personalInfo.length > 0 || hasGender || preferredLanguages.length > 0;

  return (
    <div className={"flex flex-col h-full overflow-y-auto"}>
      <div data-window-top-row="" className={cn("shrink-0 border-b border-border", isMobile ? "px-4 py-4" : "px-6 py-3")}>
        <div className={cn("flex gap-4", isMobile ? "flex-col" : "flex-wrap items-start justify-between")}>
          <div className={cn("flex items-center gap-4 min-w-0 flex-1", !isMobile && "basis-60")}>
            <Avatar name={name} email={email} contactPhoto={photo} size={isMobile ? "md" : "lg"} />
            <div className="min-w-0 flex-1">
              {/* A long name takes two lines, then ends in "…" with the whole name on hover. */}
              <h2 title={name || undefined} className={cn("font-semibold line-clamp-2 break-words", isMobile ? "text-lg" : "text-xl")}>{name || "-"}</h2>
              {hasNickname && (
                <p className="text-sm text-muted-foreground truncate" title={nicknames.map(n => n.name).join(", ")}>&ldquo;{nicknames.map(n => n.name).join(", ")}&rdquo;</p>
              )}
              {subtitleParts.length > 0 && (
                <p className="text-sm text-muted-foreground truncate" title={subtitleParts.join(" · ")}>{subtitleParts.join(" · ")}</p>
              )}
            </div>
          </div>
          {/* May not grow past the pane: in a narrow one the buttons at the end were pushed out of reach. */}
          {placeQuestion((
          <div className="flex items-center gap-1.5 max-w-full flex-wrap">
            {email && onCompose && (
              <Button variant="outline" size="xs" onClick={onCompose} className="gap-1.5 touch-manipulation">
                <Mail />
                {t("detail.compose_email")}
              </Button>
            )}
            {phone && (
              <a
                href={`tel:${phone}`}
                data-button="outline"
                data-button-size="xs"
                className="inline-flex items-center justify-center gap-1.5 rounded-md font-medium h-8 px-2.5 text-sm border border-input bg-background hover:bg-accent hover:text-accent-foreground transition-colors touch-manipulation"
              >
                <Phone className="w-4 h-4" />
                {t("context_menu.call")}
              </a>
            )}
            {/* A phone's row has no room for this label: the ⋮ fell onto a line of its own. */}
            {readOnly ? null : isMobile ? (
              <ToolbarButton label={t("form.edit_title")} onClick={onEdit} className="touch-manipulation">
                <Pencil />
              </ToolbarButton>
            ) : (
              <Button variant="outline" size="xs" onClick={onEdit} className="gap-1.5 touch-manipulation">
                <Pencil />
                {t("form.edit_title")}
              </Button>
            )}
            {/* On a phone it stays in the ⋮, which has Print too. */}
            {onPrint && !isMobile && (
              <ToolbarButton label={tCommon("print")} onClick={onPrint} className="touch-manipulation">
                <Printer />
              </ToolbarButton>
            )}
            <ToolbarButton
              label={t("detail.more_actions")}
              aria-haspopup="menu"
              aria-expanded={moreMenu.contextMenu.isOpen}
              active={moreMenu.contextMenu.isOpen}
              onClick={(e) => moreMenu.openContextMenuFrom(e.currentTarget, contact, "end")}
              className="touch-manipulation"
            >
              <MoreVertical />
            </ToolbarButton>
            {moreMenu.contextMenu.data && (
              <ContactContextMenu
                contact={moreMenu.contextMenu.data}
                position={moreMenu.contextMenu.position}
                isOpen={moreMenu.contextMenu.isOpen}
                onClose={moreMenu.closeContextMenu}
                menuRef={moreMenu.menuRef}
                inDetail
                readOnly={readOnly}
                onCompose={onCompose}
                onDelete={onDelete}
                onAddToGroup={onAddToGroup}
                onMergeWith={onMergeWith}
                onCopyToNew={onCopyToNew}
                onMoveTo={onMoveTo}
              />
            )}
          </div>
          ), isMobile ? "-mx-4 w-[calc(100%+2rem)] px-4" : "-mx-6 w-[calc(100%+3rem)] px-6")}
        </div>
      </div>

      <div className={cn("divide-y divide-border/60", isMobile ? "px-4" : "px-6")}>
        {hasContactDetails && (
          <Section title={t("detail.section_contact")}>
            <div className="space-y-3">
              {emails.map((e, i) => (
                <FieldRow key={`em${i}`} icon={Mail} label={e.label || formatContexts(e.contexts, contextLabel) || t("detail.email_default_label")}>
                  <div className="flex items-center gap-2 group">
                    <MailtoLink to={e.address} className="text-sm text-primary hover:underline break-all">
                      {e.address}
                    </MailtoLink>
                    <RowActions>
                      <MailtoLink
                        to={e.address}
                        className="p-1.5 rounded hover:bg-muted transition-colors touch-manipulation"
                        title={t("detail.compose_email")}
                        aria-label={t("detail.compose_email")}
                      >
                        <Mail className="w-3.5 h-3.5 text-muted-foreground" />
                      </MailtoLink>
                      <CopyButton value={e.address} label={t("detail.copy_email")} successMsg={t("detail.copied")} failMsg={t("detail.copy_failed")} />
                    </RowActions>
                  </div>
                </FieldRow>
              ))}

              {phones.map((p, i) => {
                const features = formatPhoneFeatures(p.features, featureLabel);
                const labelParts = [p.label, formatContexts(p.contexts, contextLabel), features].filter(Boolean) as string[];
                return (
                  <FieldRow key={`ph${i}`} icon={Phone} label={labelParts.length ? labelParts.join(" · ") : t("detail.phone_default_label")}>
                    <div className="flex items-center gap-2 group">
                      <a href={`tel:${p.number}`} className="text-sm text-primary hover:underline">
                        {p.number}
                      </a>
                      <RowActions>
                        <CopyButton value={p.number} label={t("detail.copy_phone")} successMsg={t("detail.copied")} failMsg={t("detail.copy_failed")} />
                      </RowActions>
                    </div>
                  </FieldRow>
                );
              })}

              {addresses.map((a, i) => {
                // One line per part, in the order of the address's country:
                // "Hauptstraße 1" / "10000 Berlin" / "Germany".
                const lines = formatAddressLines(a, locale);
                return (
                  <FieldRow key={`ad${i}`} icon={MapPin} label={formatContexts(a.contexts, contextLabel) || t("detail.address_default_label")}>
                    <div className="text-sm space-y-0.5" data-testid="contact-address">
                      {lines.map((line, idx) => (
                        <div key={idx} data-address-line="">{line}</div>
                      ))}
                      {a.timeZone && (
                        <div className="text-xs text-muted-foreground">{t("detail.timezone")}: {a.timeZone}</div>
                      )}
                    </div>
                  </FieldRow>
                );
              })}

              {onlineServices.map((svc, i) => (
                <FieldRow
                  key={`os${i}`}
                  icon={Globe}
                  label={[svc.service, formatContexts(svc.contexts, contextLabel)].filter(Boolean).join(" · ") || t("detail.online_service_default_label")}
                >
                  <div className="flex items-center gap-2 group">
                    {typeof svc.uri === 'string' && svc.uri.startsWith("http") ? (
                      <a href={svc.uri} target="_blank" rel="noopener noreferrer" onClick={gateLinkClick} onAuxClick={gateLinkClick} className="text-sm text-primary hover:underline break-all">
                        {svc.user || svc.uri}
                      </a>
                    ) : (
                      <span className="text-sm break-all">{svc.user || String(svc.uri ?? '')}</span>
                    )}
                    <RowActions>
                      <CopyButton value={svc.user || svc.uri} label={t("detail.copy_url")} successMsg={t("detail.copied")} failMsg={t("detail.copy_failed")} />
                    </RowActions>
                  </div>
                </FieldRow>
              ))}
            </div>
          </Section>
        )}

        {hasWork && (
          <Section title={t("detail.section_work")}>
            <div className="space-y-3">
              {orgs.map((o, i) => (
                <FieldRow key={`org${i}`} icon={Building} label={t("detail.organization_label")}>
                  <div className="text-sm">
                    {o.name}
                    {o.units && o.units.length > 0 && (
                      <span className="text-muted-foreground">{o.name ? " · " : ""}{o.units.map(u => u.name).join(", ")}</span>
                    )}
                  </div>
                </FieldRow>
              ))}
              {titles.map((tl, i) => (
                <FieldRow
                  key={`tl${i}`}
                  icon={Briefcase}
                  label={tl.kind === "role" ? t("detail.role_label") : t("detail.title_label")}
                >
                  <div className="text-sm">{tl.name}</div>
                </FieldRow>
              ))}
            </div>
          </Section>
        )}

        {hasPersonal && (
          <Section title={t("detail.section_personal")}>
            <div className="space-y-3">
              {anniversaries.map((ann, i) => {
                const years = getCompletedYears(ann.date);
                const suffixKey = ann.kind === "birth" ? "detail.age_years" : "detail.years_since";
                return (
                  <FieldRow key={`an${i}`} icon={Cake} label={t(`detail.anniversary_${ann.kind}`)}>
                    <div className="text-sm">
                      {formatContactDate(ann.date, locale, dateLocale)}
                      {years !== null && (
                        <span className="text-muted-foreground"> · {t(suffixKey, { count: years })}</span>
                      )}
                    </div>
                  </FieldRow>
                );
              })}
              {hasGender && (
                <FieldRow icon={UserCircle} label={t("detail.gender")}>
                  <div className="text-sm">
                    {contact.speakToAs?.grammaticalGender && (
                      <span>{genderText(contact.speakToAs.grammaticalGender, t)}</span>
                    )}
                    {contact.speakToAs?.pronouns && (() => {
                      const firstPronoun = Object.values(contact.speakToAs!.pronouns!)[0]?.pronouns;
                      return firstPronoun ? (
                        <span className="text-muted-foreground">{contact.speakToAs!.grammaticalGender ? " · " : ""}{firstPronoun}</span>
                      ) : null;
                    })()}
                  </div>
                </FieldRow>
              )}
              {preferredLanguages.map((lang, i) => (
                <FieldRow
                  key={`lg${i}`}
                  icon={Languages}
                  label={formatContexts(lang.contexts, contextLabel) || t("detail.language_label")}
                >
                  <div className="text-sm">{lang.language}</div>
                </FieldRow>
              ))}
              {personalInfo.map((pi, i) => (
                <FieldRow
                  key={`pi${i}`}
                  icon={Heart}
                  label={`${t(`detail.personal_${pi.kind}`)}${pi.level ? ` · ${pi.level}` : ""}`}
                >
                  <div className="text-sm">{pi.value}</div>
                </FieldRow>
              ))}
            </div>
          </Section>
        )}

        {keywords.length > 0 && (
          <Section title={t("detail.categories")}>
            <div className="flex flex-wrap gap-1.5">
              {keywords.map((kw, i) => (
                <span key={i} className="text-xs px-2 py-1 rounded-full bg-primary/10 text-primary">
                  {kw}
                </span>
              ))}
            </div>
          </Section>
        )}

        {/* The groups the contact is in; each opens the group (#1881). */}
        {memberOf.length > 0 && (
          <Section title={t("detail.groups")}>
            <div className="flex flex-wrap gap-1.5">
              {memberOf.map((group) => {
                const groupName = getContactDisplayName(group);
                return onOpenGroup ? (
                  <button
                    key={group.id}
                    type="button"
                    onClick={() => onOpenGroup(group.id)}
                    className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded-full bg-muted text-foreground hover:bg-muted/70 transition-colors touch-manipulation"
                  >
                    <UsersGroup className="w-3 h-3" />
                    {groupName}
                  </button>
                ) : (
                  <span key={group.id} className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded-full bg-muted text-foreground">
                    <UsersGroup className="w-3 h-3" />
                    {groupName}
                  </span>
                );
              })}
            </div>
          </Section>
        )}

        {relatedTo.length > 0 && (
          <Section title={t("detail.related_contacts")}>
            <div className="space-y-2">
              {relatedTo.map(([uri, rel], i) => {
                const relType = rel.relation ? Object.keys(rel.relation).find(k => rel.relation![k]) : undefined;
                // The key is the related card's uid. A value no card has (a
                // name, a URL from an import) is shown as stored; a uid no
                // card has (a deleted contact, #1707) as "Unknown contact".
                const related = findRelatedContact(uri, contact, loadedContacts);
                const relatedName = related ? getContactDisplayName(related) : "";
                const unknown = !related && relatedResolvable && looksLikeCardUid(uri);
                return (
                  <FieldRow key={`rel${i}`} icon={Users} label={relType || t("detail.related_default_label")}>
                    {unknown ? (
                      <div className="flex items-center gap-2 group">
                        <span className="text-sm text-muted-foreground" title={uri}>{t("detail.related_unknown")}</span>
                        {onRemoveRelated && !readOnly && (
                          <RowActions>
                            <button
                              type="button"
                              onClick={() => onRemoveRelated(uri)}
                              className="p-1.5 rounded hover:bg-muted transition-colors touch-manipulation"
                              title={t("detail.related_remove")}
                              aria-label={t("detail.related_remove")}
                            >
                              <X className="w-3.5 h-3.5 text-muted-foreground" />
                            </button>
                          </RowActions>
                        )}
                      </div>
                    ) : related && relatedName && onOpenContact ? (
                      <button
                        type="button"
                        onClick={() => onOpenContact(related.id)}
                        className="text-sm text-primary hover:underline break-words text-start"
                      >
                        {relatedName}
                      </button>
                    ) : (
                      <div className={relatedName ? "text-sm break-words" : "text-sm break-all"}>{relatedName || uri}</div>
                    )}
                  </FieldRow>
                );
              })}
            </div>
          </Section>
        )}

        {cryptoKeys.length > 0 && (
          <Section title={t("detail.crypto_keys")}>
            <div className="space-y-3">

             {hasCryptoKeysSlotOffers && (
              <PluginSlot name="contact-cryptokeys" extraProps={{ cryptoKeys }} />
              )}

              {!hasCryptoKeysSlotOffers &&cryptoKeys.map((key, i) => (
                <div key={i} className="rounded-md border border-border/60 bg-muted/30 p-3 space-y-1">
                  <div className="flex items-start gap-2 text-sm break-all">
                    <KeyRound className="w-4 h-4 text-muted-foreground mt-0.5 flex-shrink-0" />
                    {typeof key.uri === 'string' && key.uri.startsWith("http") ? (
                      <a href={key.uri} target="_blank" rel="noopener noreferrer" onClick={gateLinkClick} onAuxClick={gateLinkClick} className="text-primary hover:underline">
                        {key.uri}
                      </a>
                    ) : (
                      <span className="text-muted-foreground">{typeof key.uri === 'string' ? `${key.uri.substring(0, 80)}${key.uri.length > 80 ? "…" : ""}` : String(key.uri ?? '')}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </Section>
        )}

        {(contact.calendarUri || contact.schedulingUri || contact.freeBusyUri) && (
          <Section title={t("detail.calendar")}>
            <div className="space-y-3">
              {contact.calendarUri && (
                <FieldRow icon={Calendar} label={t("detail.calendar_uri")}>
                  <a href={contact.calendarUri} target="_blank" rel="noopener noreferrer" onClick={gateLinkClick} onAuxClick={gateLinkClick} className="text-sm text-primary hover:underline break-all">
                    {contact.calendarUri}
                  </a>
                </FieldRow>
              )}
              {contact.schedulingUri && (
                <FieldRow icon={Calendar} label={t("detail.scheduling_uri")}>
                  <a href={contact.schedulingUri} target="_blank" rel="noopener noreferrer" onClick={gateLinkClick} onAuxClick={gateLinkClick} className="text-sm text-primary hover:underline break-all">
                    {contact.schedulingUri}
                  </a>
                </FieldRow>
              )}
              {contact.freeBusyUri && (
                <FieldRow icon={Calendar} label={t("detail.freebusy_uri")}>
                  <a href={contact.freeBusyUri} target="_blank" rel="noopener noreferrer" onClick={gateLinkClick} onAuxClick={gateLinkClick} className="text-sm text-primary hover:underline break-all">
                    {contact.freeBusyUri}
                  </a>
                </FieldRow>
              )}
            </div>
          </Section>
        )}

        {notes.length > 0 && (
          <Section title={t("detail.notes")}>
            <div className="flex items-start gap-3">
              <StickyNote className="w-4 h-4 text-muted-foreground mt-1 flex-shrink-0" />
              <div className="text-sm space-y-2 flex-1 min-w-0">
                {notes.map((n, i) => (
                  <p key={i} className="whitespace-pre-wrap">{n.note}</p>
                ))}
              </div>
            </div>
          </Section>
        )}

        {pluginContactProps && (
          <PluginSlot name="contact-detail-section" className="w-full py-6" extraProps={pluginContactProps} />
        )}

        <div className="@container"><ContactActivity contact={contact} /></div>

        {(contact.created || contact.updated) && (
          <div className="py-4 text-xs text-muted-foreground space-y-1">
            {contact.created && <div>{t("detail.created")}: {formatContactDate(contact.created, locale, dateLocale)}</div>}
            {contact.updated && <div>{t("detail.updated")}: {formatContactDate(contact.updated, locale, dateLocale)}</div>}
          </div>
        )}
      </div>
    </div>
  );
}

function formatContexts(contexts: Record<string, boolean> | undefined, label: (key: string) => string): string {
  if (!contexts) return "";
  return Object.keys(contexts).filter(k => contexts[k]).map(label).join(", ");
}

export function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className={"py-6"}>
      <h3 className="text-xs font-semibold text-muted-foreground mb-3">{title}</h3>
      {children}
    </section>
  );
}

function FieldRow({ icon: Icon, label, children }: { icon: React.ComponentType<{ className?: string }>; label?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <Icon className="w-4 h-4 text-muted-foreground mt-1 flex-shrink-0" />
      <div className="flex-1 min-w-0">
        {label && <div className="text-xs text-muted-foreground mb-0.5">{label}</div>}
        {children}
      </div>
    </div>
  );
}

function RowActions({ children }: { children: React.ReactNode }) {
  // Shown on hover, while the keyboard is in the row and always on touch
  // screens, which have no hover (WCAG 2.1.1, 2.4.7).
  return (
    <div data-row-actions className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100 transition-opacity">
      {children}
    </div>
  );
}

function CopyButton({ value, label, successMsg, failMsg }: { value: string; label: string; successMsg: string; failMsg: string }) {
  return (
    <button
      onClick={() => void copyWithToast(value, { copied: successMsg, failed: failMsg })}
      className={"p-1.5 rounded hover:bg-muted transition-colors touch-manipulation"}
      title={label}
      aria-label={label}
    >
      <Copy className="w-3.5 h-3.5 text-muted-foreground" />
    </button>
  );
}
