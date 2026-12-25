"use client";

import { AlignLeft, Building2, Clock, ExternalLink, FileText, Folder, Mail, MapPin, Phone, Repeat, Users, CalendarEvent } from "@/components/icons";
import { useTranslations } from "next-intl";
import { Avatar } from "@/components/ui/avatar";
import { ProEmailView } from "@/components/pro/pro-email-view";
import type { CalendarHit, ContactHit, FileHit, GlobalSearchHit } from "@/lib/global-search/types";
import { getContactDisplayName, getContactPhotoRef, getContactPrimaryEmail } from "@/stores/contact-store";
import { useAuthStore } from "@/stores/auth-store";
import { useSettingsStore } from "@/stores/settings-store";
import type { TimeFormat } from "@/stores/settings-state";
import { cn } from "@/lib/cn";
import { formatFileSize } from "@/lib/file-size";
import { getEventStartDate } from "@/lib/calendar-utils";
import { descriptionAsText } from "@/lib/calendar-description";
import { useHitSubtitle } from "./hit-subtitle";

function formatDateTime(iso: string | null, timeFormat: TimeFormat): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return formatDate(date, iso.includes('T'), timeFormat);
}

function formatDate(date: Date, withTime: boolean, timeFormat: TimeFormat): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'full', ...(withTime ? { timeStyle: 'short', hour12: timeFormat === '12h' } : {}) }).format(date);
}

function OpenButton({ hit, onOpen, label }: { hit: GlobalSearchHit; onOpen: (hit: GlobalSearchHit) => void; label: string }) {
  return (
    <button
      type="button"
      onClick={() => onOpen(hit)}
      className="inline-flex shrink-0 items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-border text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
    >
      <ExternalLink className="w-3.5 h-3.5" />
      {label}
    </button>
  );
}

/** Card header shared by the non-mail previews: visual, title, subtitle, Open. */
function PreviewHeader({ visual, title, badge, subtitle, action }: {
  visual: React.ReactNode;
  title: React.ReactNode;
  badge?: React.ReactNode;
  subtitle: string;
  action: React.ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="flex items-center gap-3 min-w-0">
        {visual}
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-lg font-semibold text-foreground">
            <span className="truncate">{title}</span>
            {badge}
          </h2>
          <p className="text-sm text-muted-foreground truncate">{subtitle}</p>
        </div>
      </div>
      {action}
    </div>
  );
}

function IconChip({ icon: Icon, tint }: { icon: typeof CalendarEvent; tint: string }) {
  return (
    <span className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-lg", tint)}>
      <Icon className="h-5 w-5" />
    </span>
  );
}

/** One detail line: muted leading icon, wrapping value. */
function DetailRow({ icon: Icon, children, pre }: { icon: typeof Clock; children: React.ReactNode; pre?: boolean }) {
  return (
    <div className="flex items-start gap-2.5 text-sm">
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
      <span className={cn("min-w-0 text-foreground break-words", pre && "whitespace-pre-wrap")}>{children}</span>
    </div>
  );
}

function ContactPreview({ hit, onOpen, openLabel }: { hit: ContactHit; onOpen: (hit: GlobalSearchHit) => void; openLabel: string }) {
  const subtitleOf = useHitSubtitle();
  const contact = hit.contact;
  const name = getContactDisplayName(contact) || hit.title;
  const emails = Object.values(contact.emails ?? {}).map((e) => e.address).filter(Boolean);
  const phones = Object.values(contact.phones ?? {}).map((p) => (p as { number?: string }).number).filter(Boolean);
  const orgs = Object.values(contact.organizations ?? {}).map((o) => (o as { name?: string }).name).filter(Boolean);
  return (
    <div className="p-4 flex flex-col gap-4">
      <PreviewHeader
        visual={<Avatar name={name} email={getContactPrimaryEmail(contact) || undefined} contactPhoto={getContactPhotoRef(contact) ?? null} size="lg" className="shrink-0" />}
        title={name}
        subtitle={subtitleOf(hit)}
        action={<OpenButton hit={hit} onOpen={onOpen} label={openLabel} />}
      />
      <div className="border-t border-border" />
      <dl className="flex flex-col gap-2.5">
        {emails.map((email) => <DetailRow key={email} icon={Mail}>{email}</DetailRow>)}
        {phones.map((phone) => <DetailRow key={phone} icon={Phone}>{phone}</DetailRow>)}
        {orgs.map((org) => <DetailRow key={org} icon={Building2}>{org}</DetailRow>)}
      </dl>
    </div>
  );
}

function CalendarPreview({ hit, onOpen, openLabel, recurringLabel }: { hit: CalendarHit; onOpen: (hit: GlobalSearchHit) => void; openLabel: string; recurringLabel: string }) {
  const subtitleOf = useHitSubtitle();
  const timeFormat = useSettingsStore((s) => s.timeFormat);
  const event = hit.event;
  const start = event.start ? getEventStartDate(event) : null;
  const description = descriptionAsText(event);
  const locations = Object.values(event.locations ?? {}).map((l) => l?.name).filter(Boolean);
  const participants = Object.values(event.participants ?? {})
    .map((p) => (p as { name?: string | null; email?: string | null }))
    .map((p) => p.name || p.email)
    .filter(Boolean);
  return (
    <div className="p-4 flex flex-col gap-4">
      <PreviewHeader
        visual={<IconChip icon={CalendarEvent} tint="bg-violet-500/15 text-violet-600 dark:text-violet-400" />}
        title={hit.title}
        badge={hit.isRecurring ? (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
            <Repeat className="h-3 w-3" />
            {recurringLabel}
          </span>
        ) : undefined}
        subtitle={subtitleOf(hit)}
        action={<OpenButton hit={hit} onOpen={onOpen} label={openLabel} />}
      />
      <div className="border-t border-border" />
      <dl className="flex flex-col gap-2.5">
        <DetailRow icon={Clock}>{start && !Number.isNaN(start.getTime()) ? formatDate(start, !event.showWithoutTime, timeFormat) : event.start}</DetailRow>
        {locations.map((location) => <DetailRow key={location} icon={MapPin}>{location}</DetailRow>)}
        {description && <DetailRow icon={AlignLeft} pre>{description}</DetailRow>}
        {participants.length > 0 && <DetailRow icon={Users}>{participants.join(', ')}</DetailRow>}
      </dl>
    </div>
  );
}

function FilePreview({ hit, onOpen, openLabel }: { hit: FileHit; onOpen: (hit: GlobalSearchHit) => void; openLabel: string }) {
  const timeFormat = useSettingsStore((s) => s.timeFormat);
  return (
    <div className="p-4 flex flex-col gap-4">
      <PreviewHeader
        visual={<IconChip icon={hit.isFolder ? Folder : FileText} tint="bg-amber-500/15 text-amber-600 dark:text-amber-400" />}
        title={hit.title}
        subtitle={[hit.accountLabel, hit.folderPath].filter(Boolean).join(' · ')}
        action={<OpenButton hit={hit} onOpen={onOpen} label={openLabel} />}
      />
      <div className="border-t border-border" />
      <dl className="flex flex-col gap-2.5">
        {!hit.isFolder && <DetailRow icon={Folder}>{formatFileSize(hit.node.size)}{hit.node.type ? ` · ${hit.node.type}` : ''}</DetailRow>}
        {hit.date && <DetailRow icon={Clock}>{formatDateTime(hit.date, timeFormat)}</DetailRow>}
        <DetailRow icon={Folder}>{hit.folderPath}</DetailRow>
      </dl>
    </div>
  );
}

export interface SearchPreviewProps {
  hit: GlobalSearchHit | null;
  onOpen: (hit: GlobalSearchHit) => void;
  /** Called when the mail view's close affordance is used - clears the selection. */
  onClose: () => void;
}

/** Preview pane of the search tab: full mail view, summary card for the rest. */
export function SearchPreview({ hit, onOpen, onClose }: SearchPreviewProps) {
  const t = useTranslations('global_search');
  const tNotifications = useTranslations('notifications');
  const getClientForAccount = useAuthStore((s) => s.getClientForAccount);
  const activeAccountId = useAuthStore((s) => s.activeAccountId);

  if (!hit) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <p className="text-sm text-muted-foreground text-center">{t('preview_empty')}</p>
      </div>
    );
  }

  if (hit.kind === 'mail') {
    // The hit's own login, the active one too: the view names it, so a draft
    // reopened from here is saved over and removed through it.
    const clientOverride = getClientForAccount(hit.localAccountId) ?? undefined;
    // Without that login's client there is nothing to show: through any
    // other login the same id is another message.
    if (!clientOverride && hit.localAccountId !== activeAccountId) {
      return (
        <div className="flex h-full items-center justify-center p-6">
          <p className="text-sm text-muted-foreground text-center">{tNotifications('not_connected')}</p>
        </div>
      );
    }
    return (
      <ProEmailView
        key={`${hit.localAccountId}-${hit.id}`}
        emailId={hit.id}
        client={clientOverride}
        clientAccountId={clientOverride ? hit.localAccountId : undefined}
        accountId={hit.jmapAccountId}
        onClose={onClose}
        className="w-full"
      />
    );
  }
  const openLabel = t('open_full');
  if (hit.kind === 'contacts') return <ContactPreview hit={hit} onOpen={onOpen} openLabel={openLabel} />;
  if (hit.kind === 'calendar') return <CalendarPreview hit={hit} onOpen={onOpen} openLabel={openLabel} recurringLabel={t('recurring')} />;
  return <FilePreview hit={hit} onOpen={onOpen} openLabel={openLabel} />;
}
