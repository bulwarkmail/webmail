"use client";

import { copyWithToast } from "@/lib/clipboard";
import { ContactCard } from "@/lib/jmap/types";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Avatar } from "@/components/ui/avatar";
import {
  Mail,
  Copy,
  Phone,
  Building,
  MapPin,
  StickyNote,
  PanelRightClose,
  Pencil,
} from "@/components/icons";
import { useTranslations } from "next-intl";
import { getContactDisplayName, getContactPrimaryEmail } from "@/stores/contact-store";
import { MailtoLink } from "@/components/ui/mailto-link";

function SidebarSection({ icon: Icon, title, children }: { icon: React.ComponentType<{ className?: string }>; title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="flex items-center gap-2 mb-1.5">
        <Icon className="w-3.5 h-3.5 text-muted-foreground" />
        <h4 className="text-xs font-medium text-muted-foreground">{title}</h4>
      </div>
      <div className="space-y-1 ps-5.5">{children}</div>
    </div>
  );
}

// Contact sidebar panel that slides in from the right on desktop
export function ContactSidebarPanel({
  email,
  contact,
  senderName,
  onClose,
  onAddToContacts,
  onEditContact,
}: {
  email: string;
  contact: ContactCard | null;
  senderName?: string;
  onClose: () => void;
  onAddToContacts?: (email: string, name?: string) => void;
  onEditContact?: () => void;
}) {
  const t = useTranslations('email_viewer');
  const tCommon = useTranslations('common');
  const name = contact ? getContactDisplayName(contact) : senderName || null;
  const primaryEmail = contact ? getContactPrimaryEmail(contact) : email;
  const emails = contact?.emails ? Object.values(contact.emails) : [];
  const phones = contact?.phones ? Object.values(contact.phones) : [];
  const orgs = contact?.organizations ? Object.values(contact.organizations) : [];
  const addresses = contact?.addresses ? Object.values(contact.addresses) : [];
  const notes = Object.values(contact?.notes ?? {}).filter((n) => n.note?.trim());

  const handleCopy = (text: string) => copyWithToast(text, { copied: t('contact_sidebar.copied'), failed: t('contact_sidebar.copy_failed') });

  return (
    <div data-side-panel="contact" className="w-[320px] shrink-0 border-s border-border bg-background flex flex-col h-full animate-in slide-in-from-right-5 duration-200">
      {/* Header - h-14 with the border on the wrapper so it lines up with
          the viewer toolbar and the folder sidebar header. */}
      <div className="border-b border-border shrink-0">
        <div data-side-panel-head="" className="flex items-center justify-between gap-2 h-14 ps-4 pe-2">
          <h3 data-side-panel-title="" className="text-sm font-semibold text-foreground truncate">{t('contact_sidebar.title')}</h3>
          <Button
            variant="ghost"
            size="icon"
            onClick={onClose}
            className="h-9 w-9 shrink-0"
            aria-label={t('contact_sidebar.close')}
          >
            <PanelRightClose className="w-4 h-4" />
          </Button>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto">
        {/* Profile section */}
        <div data-person="" className="px-4 pt-5 pb-4 flex flex-col items-center text-center">
          <Avatar
            name={name || email}
            email={primaryEmail}
            size="lg"
          />
          <div className="mt-3 min-w-0 w-full">
            <div data-person-name="" className="font-semibold text-base truncate">
              {name || email}
            </div>
            {name && (
              <div className="text-sm text-muted-foreground truncate mt-0.5">
                {primaryEmail}
              </div>
            )}
            {orgs.length > 0 && orgs[0].name && (
              <div className="text-sm text-muted-foreground flex items-center justify-center gap-1 mt-1">
                <Building className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{orgs[0].name}</span>
              </div>
            )}
          </div>
        </div>

        {/* Quick actions - styled like the shared Button (default + outline,
            size sm) since MailtoLink renders an anchor, not a Button. */}
        <div data-person-actions="" className="px-4 pb-5 flex flex-col gap-2">
          <MailtoLink
            to={primaryEmail}
            data-button="default"
            data-button-size="sm"
            className="inline-flex items-center justify-center gap-2 h-9 px-3 rounded-md text-sm font-medium bg-primary text-primary-foreground hover:bg-primary/90 shadow-sm hover:shadow transition-all duration-200 focus-visible:outline-hidden"
            title={t('contact_sidebar.action_email_title')}
          >
            <Mail className="w-4 h-4" />
            {t('contact_sidebar.action_email')}
          </MailtoLink>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => handleCopy(primaryEmail)}
              className="flex-1 min-w-0 gap-2"
              title={t('contact_sidebar.action_copy_title')}
            >
              <Copy className="w-4 h-4 shrink-0" />
              <span className="truncate">{t('contact_sidebar.action_copy')}</span>
            </Button>
            {contact && onEditContact && (
              <Button
                variant="outline"
                size="sm"
                onClick={onEditContact}
                className="flex-1 min-w-0 gap-2"
                title={t('contact_sidebar.action_edit_title')}
              >
                <Pencil className="w-4 h-4 shrink-0" />
                <span className="truncate">{tCommon('edit')}</span>
              </Button>
            )}
          </div>
        </div>

        {/* Details sections */}
        {contact && (
          <div className="px-4 pb-4 space-y-4">
            {/* Emails */}
            {emails.length > 0 && (
              <SidebarSection icon={Mail} title={t('contact_sidebar.section_emails')}>
                {emails.map((e, i) => (
                  <div key={i} className="flex items-center gap-2 group">
                    <MailtoLink to={e.address} className="text-sm text-primary hover:underline truncate">
                      {e.address}
                    </MailtoLink>
                    <IconButton
                      label={t('copy')}
                      onClick={() => handleCopy(e.address)}
                      className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 shrink-0 text-muted-foreground"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </IconButton>
                  </div>
                ))}
              </SidebarSection>
            )}

            {/* Phones */}
            {phones.length > 0 && (
              <SidebarSection icon={Phone} title={t('contact_sidebar.section_phones')}>
                {phones.map((p, i) => (
                  <div key={i} className="flex items-center gap-2 group">
                    <a href={`tel:${p.number}`} className="text-sm text-primary hover:underline">
                      {p.number}
                    </a>
                    <IconButton
                      label={t('copy')}
                      onClick={() => handleCopy(p.number)}
                      className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 shrink-0 text-muted-foreground"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </IconButton>
                  </div>
                ))}
              </SidebarSection>
            )}

            {/* Organizations */}
            {orgs.length > 1 && (
              <SidebarSection icon={Building} title={t('contact_sidebar.section_organizations')}>
                {orgs.map((o, i) => (
                  <div key={i} className="text-sm">
                    {o.name}
                    {o.units && o.units.length > 0 && (
                      <span className="text-muted-foreground">{o.name ? " - " : ""}{o.units.map(u => u.name).join(", ")}</span>
                    )}
                  </div>
                ))}
              </SidebarSection>
            )}

            {/* Addresses */}
            {addresses.length > 0 && (
              <SidebarSection icon={MapPin} title={t('contact_sidebar.section_addresses')}>
                {addresses.map((a, i) => (
                  <div key={i} className="text-sm text-muted-foreground">
                    {a.full || a.fullAddress
                      ? (a.full || a.fullAddress)
                      : a.components && a.components.length > 0
                        ? a.components.filter(c => c.kind !== 'separator').map(c => c.value).filter(Boolean).join(", ")
                        : [a.street, a.locality, a.region, a.postcode, a.country].filter(Boolean).join(", ")}
                  </div>
                ))}
              </SidebarSection>
            )}

            {/* Notes */}
            {notes.length > 0 && (
              <SidebarSection icon={StickyNote} title={t('contact_sidebar.section_notes')}>
                {notes.map((n, i) => (
                  <p key={i} className="text-sm text-muted-foreground whitespace-pre-wrap">{n.note}</p>
                ))}
              </SidebarSection>
            )}
          </div>
        )}

        {/* No contact found message */}
        {!contact && (
          <div data-person-note="" className="px-4 pb-4 text-center space-y-3">
            <p className="text-xs text-muted-foreground">
              {t('contact_sidebar.not_in_contacts')}
            </p>
            {onAddToContacts && (
              <button
                onClick={() => onAddToContacts(email, senderName)}
                data-button="outline"
                data-button-size="xs"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:text-primary/80 px-3 py-2 rounded-md hover:bg-muted transition-colors border border-border"
              >
                <Mail className="w-3.5 h-3.5" />
                {t('contact_sidebar.add_to_contacts')}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
