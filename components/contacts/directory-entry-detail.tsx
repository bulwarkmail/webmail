"use client";

import { useLocale, useTranslations } from "next-intl";
import { Mail, UserPlus, Printer, Building } from "@/components/icons";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { MailtoLink } from "@/components/ui/mailto-link";
import { ToolbarButton } from "@/components/ui/toolbar";
import { formatAddressLines } from "@/lib/address-format";
import { formatPrintTimeZone } from "@/lib/calendar-print";
import { departmentKey, type DirectoryProfile } from "@/lib/contacts/employee-directory";
import { useCollectionNames } from "@/hooks/use-collection-names";
import { getContactPhotoRef, useContactStore, type DirectoryEntry } from "@/stores/contact-store";
import { useSettingsStore } from "@/stores/settings-store";

interface DirectoryEntryDetailProps {
  entry: DirectoryEntry | null;
  /** The details a shared address book holds on the entry (lib/contacts/employee-directory). */
  profile?: DirectoryProfile;
  onCompose: (entry: DirectoryEntry) => void;
  onAddToContacts: (entry: DirectoryEntry) => void;
  /** Print the entry on a sheet of its own. */
  onPrint?: (entry: DirectoryEntry) => void;
  /** List everyone in a department (a departmentKey). */
  onBrowseDepartment?: (department: string) => void;
}

/** The time it is now in a time zone, in the user's clock format; null for a zone the browser doesn't know. */
function localTime(timeZone: string, locale: string, hour12: boolean): string | null {
  try {
    return new Intl.DateTimeFormat(locale, { timeZone, hour: "numeric", minute: "2-digit", hour12 }).format(new Date());
  } catch {
    return null;
  }
}

/** Read-only view of one directory entry, with its profile when there is one. */
export function DirectoryEntryDetail({ entry, profile, onCompose, onAddToContacts, onPrint, onBrowseDepartment }: DirectoryEntryDetailProps) {
  const t = useTranslations("contacts.directory");
  const tDetail = useTranslations("contacts.detail");
  const tForm = useTranslations("contacts.form");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const timeFormat = useSettingsStore((s) => s.timeFormat);
  const addressBooks = useContactStore((s) => s.addressBooks);
  const shownName = useCollectionNames();

  if (!entry) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-2 text-muted-foreground p-6 text-center">
        <Building className="w-8 h-8" />
        <p className="text-sm">{t("select_hint")}</p>
      </div>
    );
  }

  const photo = profile ? getContactPhotoRef(profile.card) : undefined;
  // A person with a job title is introduced by it; anything else by its kind.
  const subtitle = profile && profile.titles.length > 0
    ? profile.titles.join(", ")
    : entry.type ? t(`type.${entry.type}`) : null;
  const sourceBook = profile
    ? addressBooks.find((book) => profile.card.addressBookIds?.[book.id])
    : undefined;
  const zone = profile?.timeZone;
  const zoneTime = zone ? localTime(zone, locale, timeFormat === "12h") : null;
  // The units are the end of the department path; with several organizations it starts with the organization's name.
  const unitOffset = profile ? profile.departmentPath.length - profile.units.length : 0;
  const organizationBrowsable = !!profile?.organization && unitOffset === 1;

  const departmentLink = (label: string, path: string[]) => onBrowseDepartment ? (
    <button
      type="button"
      onClick={() => onBrowseDepartment(departmentKey(path))}
      aria-label={[tForm("department"), label].join(" / ")}
      className="text-primary hover:underline text-start"
    >
      {label}
    </button>
  ) : <span>{label}</span>;

  return (
    <div className="h-full overflow-y-auto">
      <div className="flex flex-col items-center gap-3 px-6 pt-10 pb-6 text-center border-b border-border">
        <Avatar name={entry.name} email={entry.email} contactPhoto={photo} size="lg" />
        <div className="min-w-0 max-w-full">
          <h2 className="text-lg font-semibold break-words">{entry.name}</h2>
          {subtitle && <p className="text-sm text-muted-foreground mt-0.5 break-words">{subtitle}</p>}
        </div>
        <div className="flex flex-wrap items-center justify-center gap-1.5">
          <Button size="xs" className="gap-1.5" onClick={() => onCompose(entry)}>
            <Mail />
            {t("write_email")}
          </Button>
          <Button size="xs" variant="outline" className="gap-1.5" onClick={() => onAddToContacts(entry)}>
            <UserPlus />
            {t("add_to_contacts")}
          </Button>
          {onPrint && (
            <ToolbarButton label={tCommon("print")} onClick={() => onPrint(entry)}>
              <Printer />
            </ToolbarButton>
          )}
        </div>
      </div>
      <dl className="px-6 py-4 space-y-3 text-sm">
        <div>
          <dt className="text-xs text-muted-foreground">{t("email")}</dt>
          <dd className="break-all select-text">
            <MailtoLink to={entry.email} className="text-primary hover:underline">{entry.email}</MailtoLink>
          </dd>
        </div>
        {profile?.phones.map((phone, i) => (
          <div key={`phone-${i}`}>
            <dt className="text-xs text-muted-foreground">{phone.label || tDetail("phone_default_label")}</dt>
            <dd className="select-text">
              <a href={`tel:${phone.number}`} className="text-primary hover:underline">{phone.number}</a>
            </dd>
          </div>
        ))}
        {profile?.organization && (
          <div>
            <dt className="text-xs text-muted-foreground">{tDetail("organization_label")}</dt>
            <dd>{organizationBrowsable ? departmentLink(profile.organization, [profile.organization]) : profile.organization}</dd>
          </div>
        )}
        {profile && profile.units.length > 0 && (
          <div>
            <dt className="text-xs text-muted-foreground">{tForm("department")}</dt>
            {/* Largest unit first; each one lists everyone in it. */}
            <dd className="flex flex-wrap items-baseline gap-x-1">
              {profile.units.map((unit, i) => (
                <span key={i} className="inline-flex items-baseline gap-x-1">
                  {i > 0 && <span aria-hidden="true" className="text-muted-foreground">/</span>}
                  {departmentLink(unit, profile.departmentPath.slice(0, unitOffset + i + 1))}
                </span>
              ))}
            </dd>
          </div>
        )}
        {profile && profile.roles.length > 0 && (
          <div>
            <dt className="text-xs text-muted-foreground">{tDetail("role_label")}</dt>
            <dd>{profile.roles.join(", ")}</dd>
          </div>
        )}
        {profile?.offices.map((office, i) => (
          <div key={`office-${i}`}>
            <dt className="text-xs text-muted-foreground">{office.label || tDetail("address_default_label")}</dt>
            <dd className="select-text">
              {formatAddressLines(office, locale).map((line, idx) => <div key={idx}>{line}</div>)}
            </dd>
          </div>
        ))}
        {zone && (
          <div>
            <dt className="text-xs text-muted-foreground">{tDetail("timezone")}</dt>
            <dd>
              {formatPrintTimeZone(zone, locale)}
              {zoneTime && <div className="text-xs text-muted-foreground">{zoneTime}</div>}
            </dd>
          </div>
        )}
        {profile && profile.skills.length > 0 && (
          <div>
            <dt className="text-xs text-muted-foreground">{tDetail("personal_expertise")}</dt>
            <dd>{profile.skills.join(", ")}</dd>
          </div>
        )}
      </dl>
      <p className="px-6 pb-6 text-xs text-muted-foreground">
        {sourceBook && <>{shownName.addressBook(sourceBook)} </>}
        {t("read_only_note")}
      </p>
    </div>
  );
}
