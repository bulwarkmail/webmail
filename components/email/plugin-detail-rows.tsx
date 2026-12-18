"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Email } from "@/lib/jmap/types";
import { emailToReadView } from "@/lib/plugin-projection";
import {
  askDetailRows,
  detailGroupsFor,
  detailRowsVersion,
  detailRowsWanted,
  subscribeDetailRows,
  type DetailCategory,
  type DrawnDetailGroup,
} from "@/lib/plugin-sandbox/detail-rows";
import { readerMessageKey } from "@/lib/plugin-sandbox/reader-notices";
import { subscribeSurfaceSignals } from "@/lib/plugin-sandbox/surface-signals";
import { TONE_TEXT_CLASS } from "@/lib/plugin-sandbox/surface-data";
import { gateLinkClick, linkCheckActive, normaliseLinkHref, resolveExternalLink } from "@/lib/plugin-hook-result";
import { useGatedPageLinks } from "@/hooks/use-gated-page-links";
import { openCheckedLink } from "@/lib/sidebar-app-links";
import { cn } from "@/lib/cn";

// Plugins' rows in a message's details (onEmailDetailRows), drawn with the
// panel's own label and value rows. The panel mounts this only while a
// plugin gives rows (useDetailRowsWanted).

const EMPTY: readonly DrawnDetailGroup[] = [];
// The catalogue's name for this surface (lib/plugin-slot-catalog.ts).
const surface = 'email-details-rows';

export function useDetailRowsWanted(): boolean {
  return useSyncExternalStore(subscribeSurfaceSignals, detailRowsWanted, () => false);
}

/** The plugins' groups for one message: the last answer at once, asked again when the details open. */
export function usePluginDetailGroups(email: Email, wanted: boolean): readonly DrawnDetailGroup[] {
  const key = readerMessageKey(email.id, email.sourceAccountId);
  const groups = useSyncExternalStore(subscribeDetailRows, () => (wanted ? detailGroupsFor(key) : EMPTY), () => EMPTY);
  const version = useSyncExternalStore(subscribeDetailRows, detailRowsVersion, () => 0);
  // The headers and body come a moment after the list's copy of the message:
  // the plugins that read them are asked again then.
  const bodyReady = !!email.bodyValues;
  const latest = useRef(email);
  useEffect(() => { latest.current = email; });
  useEffect(() => {
    if (wanted) askDetailRows(key, () => emailToReadView(latest.current));
  }, [key, version, wanted, bodyReady]);
  return groups;
}

/** A row's link opens as a link in a message does: the user's link checks, a new tab. */
async function openLink(href: string): Promise<void> {
  const activated = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive === true;
  const target = linkCheckActive()
    ? await resolveExternalLink({ href, target: "_blank" })
    : normaliseLinkHref(href);
  if (target) openCheckedLink(target, activated);
}

/** The panel's grid of label and value, as its own blocks use. */
export const DETAIL_GRID_CLASS = "grid grid-cols-1 @sm:grid-cols-[minmax(4.5rem,7rem)_minmax(0,1fr)] gap-x-4 gap-y-1.5";

function Rows({ group }: { group: DrawnDetailGroup }) {
  // Every way of opening a row's link meets the link checks, as a link in the
  // message does: a middle click and the browser's menu too.
  const [root, setRoot] = useState<HTMLDListElement | null>(null);
  useGatedPageLinks(root, group);
  return (
    <dl ref={setRoot} className={DETAIL_GRID_CLASS} data-plugin-detail-group={group.key} data-plugin-surface={surface}>
      {group.rows.map((row, i) => (
        <div key={i} className="contents">
          <dt className="text-muted-foreground text-xs @sm:pt-1"><bdi>{row.label}</bdi></dt>
          <dd className={cn(
            "text-sm min-w-0 break-words",
            row.tone && row.tone !== "neutral" ? TONE_TEXT_CLASS[row.tone] : "text-foreground",
            row.mono && "font-mono text-xs",
          )}>
            {row.link ? (
              <a
                href={row.link}
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2 hover:text-foreground"
                onClick={(e) => { e.preventDefault(); void openLink(row.link!); }}
                onAuxClick={gateLinkClick}
              >
                <bdi>{row.value}</bdi>
              </a>
            ) : <bdi>{row.value}</bdi>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** The groups that go under one block of the panel, after its own rows. */
export function PluginDetailRows({ groups, category }: { groups: readonly DrawnDetailGroup[]; category: DetailCategory }) {
  const mine = groups.filter((g) => g.category === category);
  if (mine.length === 0) return null;
  return <div className="mt-1.5 space-y-1.5">{mine.map((g) => <Rows key={g.key} group={g} />)}</div>;
}

/**
 * The groups without a block, or whose block the panel doesn't show for this
 * message: a section of their own at the bottom, each under its title.
 */
export function PluginDetailSections({ groups, shown, heading }: { groups: readonly DrawnDetailGroup[]; shown: ReadonlySet<DetailCategory>; heading: (children: React.ReactNode) => React.ReactNode }) {
  const own = groups.filter((g) => !g.category || !shown.has(g.category));
  if (own.length === 0) return null;
  return (
    <>
      {own.map((g) => (
        <section key={g.key} className="min-w-0" data-plugin-detail-section={g.key}>
          {heading(g.title ?? g.pluginName)}
          <Rows group={g} />
        </section>
      ))}
    </>
  );
}
