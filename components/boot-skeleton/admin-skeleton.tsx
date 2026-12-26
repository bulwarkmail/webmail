/**
 * The admin panel as it loads (components/admin/admin-shell.tsx): the rail
 * with Admin current, the page list with its group headings, and the
 * content column; on phones the top bar, the page list or a page, and the
 * bottom bar. Page names, group headings and page descriptions are drawn for
 * real when the shell passes them (`names`, from the catalog); where no
 * catalog is loaded yet they are placeholders, like the rest.
 */
import { ArrowLeft, LogOut, UserShield, Password } from "@/components/icons";
import { ADMIN_GROUPS, ADMIN_PAGE_ICONS } from "@/components/admin/admin-page-icons";
import type { AdminNavText } from "@/components/admin/admin-nav-text";
import { ADMIN_PAGES, type AdminPageDef, type AdminPageId } from "@/lib/admin/admin-nav";
import { cn } from "@/lib/cn";
import { SIDEBAR_HEAD, SIDEBAR_HEADING, SIDEBAR_HEADING_RULED, SIDEBAR_HEADING_TEXT } from "@/components/layout/sidebar/sidebar-look";
import { SidebarRule } from "@/components/layout/sidebar/sidebar-parts";
import { SidebarRowSkeleton } from "./sidebar-skeleton";
import { Bar, Block, SkeletonRegion, repeat, textWidth } from "./kit";
import { TextLine } from "./login-skeleton";
import { ProFrameSkeleton } from "./pro-frame-skeleton";
import { SearchField, SectionNavSkeleton } from "./settings-skeleton";
import { BottomBarSkeleton, MvTopBarSkeleton, RailSkeleton, type RailLabels } from "./shell";

const GROUPS = ADMIN_GROUPS.map((group) => ({
  group,
  pages: ADMIN_PAGES.filter((page) => page.group === group),
}));

/** The texts of the session links (admin.shell.change_password, sign_out). */
export interface AdminSessionLabels {
  changePassword: string;
  signOut: string;
}

/** The page and group names the skeleton draws, in the user's language. */
export type AdminSkeletonNames = Pick<AdminNavText, "page" | "description" | "group">;

/** A page's name, or a bar of about its length without a catalog. */
function PageName({ id, names }: { id: AdminPageId; names?: AdminSkeletonNames }) {
  return names ? <>{names.page(id)}</> : <Bar w={`${4 + (id.length % 4)}rem`} />;
}

/** A group's heading (none for `top`), or a short bar without a catalog. */
function GroupHeading({ group, names, className }: { group: AdminPageDef["group"]; names?: AdminSkeletonNames; className: string }) {
  if (group === "top") return null;
  return names
    ? <span className={className}>{names.group(group)}</span>
    : <Bar className="my-1 h-2.5" w="4rem" />;
}

function pageDef(id: AdminPageId | null | undefined): AdminPageDef | null {
  return id ? ADMIN_PAGES.find((page) => page.id === id) ?? null : null;
}

/**
 * "Change password" and "Sign out of admin", which a password admin gets
 * once the session check is done. Drawn while it runs (here and in the
 * shell), so the foot of the list doesn't grow under the pointer then; a
 * Stalwart admin signed in automatically loses them. Bars where the shell
 * has no texts to hand over yet.
 */
export function AdminSessionLinksSkeleton({ labels }: { labels?: AdminSessionLabels }) {
  return (
    <div aria-hidden="true">
      <SidebarRowSkeleton icon={Password}>{labels ? labels.changePassword : <Bar w="7rem" />}</SidebarRowSkeleton>
      <SidebarRowSkeleton icon={LogOut}>{labels ? labels.signOut : <Bar w="7.5rem" />}</SidebarRowSkeleton>
    </div>
  );
}

/** The pages in their groups (PageListGroup, PageListRow). */
function PageRows({ active, names }: { active?: AdminPageId | null; names?: AdminSkeletonNames }) {
  return GROUPS.map(({ group, pages }, groupIndex) => (
    <div key={group}>
      {group !== "top" ? (
        <div className={cn(SIDEBAR_HEADING, SIDEBAR_HEADING_RULED, "ps-6 pe-2")}>
          <span className="flex min-h-5 items-center"><GroupHeading group={group} names={names} className={SIDEBAR_HEADING_TEXT} /></span>
        </div>
      ) : groupIndex > 0 ? <SidebarRule /> : null}
      {pages.map((page) => (
        <SidebarRowSkeleton key={page.id} icon={ADMIN_PAGE_ICONS[page.id]} selected={active === page.id}>
          <span className="truncate"><PageName id={page.id} names={names} /></span>
        </SidebarRowSkeleton>
      ))}
    </div>
  ));
}

/** The about card at the foot of the list (AboutFooter): logo, name and version, source link. */
function AboutFooterSkeleton() {
  return (
    <div aria-hidden="true" className="px-3 py-2">
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-3 flex-1 min-w-0">
          <Block className="w-7 h-7 shrink-0" />
          <div className="min-w-0 flex-1">
            <TextLine className="text-xs font-medium" w="5rem" />
            <TextLine className="text-2xs" w="7rem" />
          </div>
        </div>
        <TextLine className="shrink-0 text-2xs w-12" w="100%" />
      </div>
    </div>
  );
}

/**
 * What the content column shows while the admin session is checked: the row
 * of section names and the sections, as Settings draws them. `status` is
 * announced; the boot skeleton leaves it out, its region carries the one
 * status message.
 */
export function AdminContentSkeleton({ status }: { status?: string }) {
  return (
    <>
      <SectionNavSkeleton />
      <AdminBodySkeleton status={status} />
    </>
  );
}

/**
 * Placeholders for a page's sections (SettingsSection: a heading and rows of
 * settings): the pages show it while they fetch, so the
 * boot skeleton's shapes stay where they are. `status` is announced.
 */
export function AdminBodySkeleton({ status }: { status?: string }) {
  return (
    <div data-testid="admin-body-skeleton">
      {status ? <span role="status" className="sr-only">{status}</span> : null}
      <div aria-hidden="true" className="space-y-8">
        {repeat(2, (s) => (
          <div className="space-y-4">
            <TextLine className="text-lg font-medium" w={s === 0 ? "8rem" : "11rem"} />
            <div className="space-y-4">
              {repeat(s === 0 ? 4 : 3, (i) => (
                <div className="flex items-center justify-between gap-4 py-1">
                  <div className="min-w-0 flex-1 space-y-1">
                    <TextLine className="text-sm" w={textWidth(i + s * 4, 25, 25)} />
                    <TextLine className="text-xs" w={textWidth(i + s * 4 + 2, 40, 35)} />
                  </div>
                  <Block className={i % 2 === 0 ? "h-6 w-11 rounded-full shrink-0" : "h-9 w-48 shrink-0"} />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export interface AdminSkeletonProps {
  /** common.loading */
  label?: string;
  /**
   * The open page, as the shell reads it from the URL: null for /admin.
   * Leave it out where the URL isn't the admin's own (a connector link):
   * then the boot script's data-boot-pane picks the phone list or a page.
   */
  page?: AdminPageId | null;
  /** settings.back_to_mail, for the box above the page list. */
  backLabel?: string;
  /** shell.admin_search, the search field's placeholder. */
  searchLabel?: string;
  /** The phone bottom bar's labels. */
  labels?: RailLabels;
  /** Page and group names; placeholders without them. */
  names?: AdminSkeletonNames;
  /** The session links' texts; placeholders without them. */
  sessionLabels?: AdminSessionLabels;
}

/**
 * The page list and the page beside it. `embedded`: in a tab of the Pro
 * shell, which has the rail and the way back to the mail.
 */
export function AdminSkeletonBody({ page, embedded = false, backLabel, searchLabel, names, sessionLabels }: Pick<AdminSkeletonProps, "page" | "backLabel" | "searchLabel" | "names" | "sessionLabels"> & { embedded?: boolean }) {
  return (
    <>
      <div aria-hidden="true" data-side-pane="" className="flex shrink-0 flex-col border-e border-border bg-secondary max-lg:max-w-52" style={{ width: "var(--boot-settings-nav-w, 256px)" }}>
        {embedded ? null : (
          <div data-app-bar="" className={SIDEBAR_HEAD}>
            <span className="flex h-9 w-full items-center px-2 text-sm font-medium text-muted-foreground">
              <ArrowLeft className="me-2 h-4 w-4" />
              {backLabel ?? <TextLine className="flex-1" w="6rem" />}
            </span>
          </div>
        )}

        <div className="px-2 pt-2"><SearchField placeholder={searchLabel} /></div>
        <div className="flex-1 overflow-hidden pt-1 pb-2">
          <PageRows active={page} names={names} />
        </div>

        <div className="flex min-h-[calc(3.5rem+1px)] flex-col justify-center border-t border-border px-1 py-1">
          <div className="-mx-1 pb-1"><AdminSessionLinksSkeleton labels={sessionLabels} /></div>
          <AboutFooterSkeleton />
        </div>
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        {embedded ? null : (
          <div data-window-only="" data-window-row-right="" className="h-14 box-content shrink-0 items-center gap-2 border-b border-border px-2 sm:px-4 lg:px-6">
            <TextLine className="text-sm" w="6rem" />
          </div>
        )}
        <div className="flex-1 overflow-hidden">
          <div className="mx-auto max-w-3xl px-6 py-6">
            <AdminContentSkeleton />
          </div>
        </div>
      </div>
    </>
  );
}

export function AdminSkeleton({ label, page, backLabel, searchLabel, labels, names, sessionLabels }: AdminSkeletonProps) {
  const def = pageDef(page);
  // Phone: the list at /admin, the page below it.
  const showIndex = page === undefined ? "boot-open:hidden" : page === null ? "" : "hidden";
  const showPage = page === undefined ? "hidden boot-open:block" : page === null ? "hidden" : "";

  return (
    <>
    {/* With Tabs on, the Pro shell opens it in a tab (app/(main)/admin/_tabs-takeover.tsx). */}
    <div className="hidden boot-pro-frame:block">
      <ProFrameSkeleton label={label} surface="admin" />
    </div>
    <SkeletonRegion
      surface="admin"
      label={label}
      className="boot-pro-frame:hidden flex flex-col h-dvh bg-background desk:mv:bg-[var(--mv-canvas)] pt-[var(--app-top-inset)]"
    >
      <MvTopBarSkeleton search={false} menu={false} active="admin" className="hidden desk:mv:flex" />
      {/* Desktop */}
      <div className="hidden desk:flex flex-1 min-h-0 desk:mv:mb-4 desk:mv:mx-4 desk:mv:rounded-[var(--mv-card-radius)] desk:mv:bg-background desk:mv:overflow-hidden">
        <RailSkeleton active="admin" className="flex desk:mv:hidden" />

        <AdminSkeletonBody page={page} backLabel={backLabel} searchLabel={searchLabel} names={names} sessionLabels={sessionLabels} />
      </div>

      {/* Phone and tablet */}
      <div className="flex desk:hidden flex-1 min-h-0 flex-col">
        <div aria-hidden="true" className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-background px-4">
          <span className="grid h-11 w-11 shrink-0 place-items-center text-foreground">
            <ArrowLeft className="h-5 w-5" />
          </span>
          <div className={cn("flex min-w-0 items-center gap-2", showIndex)}>
            <UserShield className="h-5 w-5 text-muted-foreground" />
            <span className="truncate text-lg font-semibold">{labels?.admin ?? "Admin"}</span>
          </div>
          <div className={cn("min-w-0 items-center gap-2", page === undefined ? "hidden boot-open:flex" : page === null ? "hidden" : "flex")}>
            {def && names ? (
              <span className="truncate text-lg font-semibold">{names.page(def.id)}</span>
            ) : (
              <TextLine className="text-lg font-semibold w-32" w="100%" />
            )}
          </div>
        </div>

        <div className="flex-1 overflow-hidden">
          <div aria-hidden="true" className={showIndex}>
            <div className="px-2 pt-2 pb-1"><SearchField placeholder={searchLabel} /></div>
            <PageRows names={names} />
          </div>
          <div className={cn("p-4", showPage)}>
            <AdminContentSkeleton />
          </div>
        </div>

        <BottomBarSkeleton active="admin" labels={labels} className="flex" />
      </div>
    </SkeletonRegion>
    </>
  );
}
