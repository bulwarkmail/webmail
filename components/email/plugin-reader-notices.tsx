"use client";

import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ComponentType, type RefObject } from "react";
import { useTranslations } from "next-intl";
import type { Email } from "@/lib/jmap/types";
import { emailToReadView } from "@/lib/plugin-projection";
import {
  askReaderNotices,
  readerMessageKey,
  readerNoticesFor,
  readerNoticesVersion,
  readerNoticesWanted,
  runReaderNoticeAction,
  subscribeReaderNotices,
  DISMISS_ACTION_ID,
  type DrawnReaderNotice,
} from "@/lib/plugin-sandbox/reader-notices";
import { subscribeSurfaceSignals } from "@/lib/plugin-sandbox/surface-signals";
import { afterPaint } from "@/lib/plugin-sandbox/frame-start-queue";
import type { PluginTone } from "@/lib/plugin-sandbox/surface-data";
import { AlertTriangle, CheckCircle, Info, Loader2, Puzzle, ShieldAlert, X, iconForName } from "@/components/icons";
import { cn } from "@/lib/cn";
import { pluginDeviceType, useUIStore } from "@/stores/ui-store";
import { ReaderNotice, ReaderNoticeAction, type ReaderNoticeTone } from "./reader-banners";

// Plugins' reader notices (onReaderNotices, api.ui.setReaderNotices), drawn
// with the reader's own notice row. The reader mounts this only while some
// plugin uses the surface (useReaderNoticesWanted), so a message open costs
// nothing more without one.

const TONE: Record<PluginTone, ReaderNoticeTone> = {
  neutral: "muted",
  info: "foreground",
  success: "success",
  warning: "warning",
  danger: "destructive",
};

type NoticeIcon = ComponentType<{ className?: string; "aria-hidden"?: boolean | "true" | "false" }>;

const TONE_ICON: Record<PluginTone, NoticeIcon> = {
  neutral: Info,
  info: Info,
  success: CheckCircle,
  warning: AlertTriangle,
  danger: ShieldAlert,
};

/**
 * Tones that state a verdict about the message. A plugin's notice in one of
 * them carries the plugin mark, so it can't pass for the reader's own
 * security notices (authentication, external sender, S/MIME and PGP), which
 * never have one. Every plugin notice names its plugin in the tooltip and in
 * the accessible name.
 */
const MARKED_TONES: ReadonlySet<PluginTone> = new Set(['success', 'warning', 'danger']);

function BusyIcon({ className, ...rest }: { className?: string; "aria-hidden"?: boolean | "true" | "false" }) {
  return <Loader2 {...rest} className={cn(className, "animate-spin")} />;
}

const EMPTY: readonly DrawnReaderNotice[] = [];

/** Whether any plugin draws reader notices: the reader mounts PluginReaderNotices only then. */
export function useReaderNoticesWanted(): boolean {
  return useSyncExternalStore(subscribeSurfaceSignals, readerNoticesWanted, () => false);
}

/**
 * The plugins' notices for one message: what they answered last for it at
 * once, then each new answer as it comes. Asks again when the message, its
 * body or the plugins that answer change.
 */
function usePluginReaderNotices(email: Email): readonly DrawnReaderNotice[] {
  const key = readerMessageKey(email.id, email.sourceAccountId);
  const notices = useSyncExternalStore(subscribeReaderNotices, () => readerNoticesFor(key), () => EMPTY);
  const version = useSyncExternalStore(subscribeReaderNotices, readerNoticesVersion, () => 0);
  // A message from the list first, its body a moment later: the plugins
  // that read the text or the attachments are asked again then.
  const bodyReady = !!email.bodyValues;
  // Asked again when the layout changes device type (a window made narrow,
  // a tablet turned): the plugins get it with the message.
  const deviceType = useUIStore(pluginDeviceType);
  const latest = useRef(email);
  useEffect(() => { latest.current = email; });
  // Asked once the body has been drawn: the question carries the message to
  // every plugin that answers. What they said before is drawn with the body.
  useEffect(() => afterPaint(() => askReaderNotices(key, () => emailToReadView(latest.current))), [key, version, bodyReady, deviceType]);
  return notices;
}

/** Within this long after the user's click or key, notices that come in may move the text (the user is still arriving). */
export const SETTLE_AFTER_INPUT_MS = 450;

let lastInput = -Infinity;
let inputWatched = false;
function watchInput(): void {
  if (inputWatched || typeof document === "undefined") return;
  inputWatched = true;
  const note = () => { lastInput = performance.now(); };
  for (const type of ["pointerdown", "keydown"]) document.addEventListener(type, note, { capture: true, passive: true });
}

function scrollerOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const overflow = getComputedStyle(p).overflowY;
    if ((overflow === "auto" || overflow === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  // The phone reader scrolls with the page.
  const page = document.scrollingElement as HTMLElement | null;
  return page && page.scrollHeight > page.clientHeight ? page : null;
}

/**
 * Notices of a message seen before come with its body. Those of a new one
 * come when the plugins answer, which on a phone is up to two seconds later:
 * dropped in above the text, they moved what the user was reading. Right
 * after the click that opened the message they may still push it down (the
 * user hasn't started reading); later the reader's scroll position moves with
 * them, so the text stays where it is. The browser does that itself when the
 * reader is scrolled (scroll anchoring); at the top it doesn't.
 */
function useKeepReadingPlace(ref: RefObject<HTMLDivElement | null>, notices: readonly unknown[]): void {
  const height = useRef(0);
  useEffect(() => { watchInput(); }, []);
  useLayoutEffect(() => {
    const el = ref.current;
    const before = height.current;
    const now = el ? el.offsetHeight : 0;
    height.current = now;
    const grew = now - before;
    if (!el || grew <= 0 || performance.now() - lastInput < SETTLE_AFTER_INPUT_MS) return;
    const scroller = scrollerOf(el);
    if (!scroller || scroller.scrollTop !== 0) return;
    // Only when the notices are above what the user sees of the message.
    if (el.getBoundingClientRect().top > scroller.getBoundingClientRect().top + scroller.clientHeight) return;
    scroller.scrollTop = grew;
  }, [ref, notices]);
}

/**
 * The block of plugin notices under a message's header, drawn like the
 * reader's own notice blocks. `padding` replaces the side padding.
 */
export function PluginReaderNotices({ email, padding = "px-6" }: { email: Email; padding?: string }) {
  const t = useTranslations("plugin_data_surfaces");
  const tSafety = useTranslations("plugin_safety");
  const notices = usePluginReaderNotices(email);
  const blockRef = useRef<HTMLDivElement>(null);
  useKeepReadingPlace(blockRef, notices);
  if (notices.length === 0) return null;
  const run = (notice: DrawnReaderNotice, actionId: string) => runReaderNoticeAction(notice, actionId, email.id, email.sourceAccountId);
  return (
    <div ref={blockRef} className="border-b border-border bg-muted/30 isolate" data-plugin-reader-notices="" data-plugin-list-avoid="">
      <div className={cn(padding, "py-1.5 flex flex-col gap-3")}>
        {notices.map((notice) => {
          const named = notice.icon ? iconForName(notice.icon) : undefined;
          const Icon: NoticeIcon = notice.busy ? BusyIcon : named ?? TONE_ICON[notice.tone];
          const hasActions = notice.actions.length > 0 || notice.dismissible;
          return (
            <ReaderNotice
              key={notice.key}
              icon={Icon}
              tone={TONE[notice.tone]}
              label={notice.title ? tSafety("notice_label", { title: notice.title, plugin: notice.pluginName }) : notice.pluginName}
              rootProps={{ "data-plugin-notice": notice.key, title: notice.pluginName, ...(notice.busy ? { "aria-busy": true } : {}) }}
              actions={hasActions ? (
                <>
                  {notice.actions.map((action) => {
                    const ActionIcon = action.icon ? iconForName(action.icon) : undefined;
                    return (
                      <ReaderNoticeAction
                        key={action.id}
                        onClick={() => run(notice, action.id)}
                        className={action.primary ? "text-foreground font-medium" : undefined}
                        data-plugin-notice-action={action.id}
                      >
                        {ActionIcon && <ActionIcon className="w-3.5 h-3.5 flex-shrink-0" aria-hidden />}
                        {action.label}
                      </ReaderNoticeAction>
                    );
                  })}
                  {notice.dismissible && (
                    <ReaderNoticeAction
                      onClick={() => run(notice, DISMISS_ACTION_ID)}
                      aria-label={t("dismiss")}
                      title={t("dismiss")}
                      className="px-2"
                      data-plugin-notice-action={DISMISS_ACTION_ID}
                    >
                      <X className="w-4 h-4" aria-hidden />
                    </ReaderNoticeAction>
                  )}
                </>
              ) : undefined}
            >
              {MARKED_TONES.has(notice.tone) && (
                <Puzzle className="float-end ms-2 mt-0.5 w-3.5 h-3.5 text-muted-foreground" aria-hidden data-plugin-mark="" />
              )}
              {notice.title && <span className="block font-medium"><bdi>{notice.title}</bdi></span>}
              {notice.text && <span className="block whitespace-pre-line"><bdi>{notice.text}</bdi></span>}
            </ReaderNotice>
          );
        })}
      </div>
    </div>
  );
}
