"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { flushSync } from "react-dom";
import { useTranslations } from "next-intl";
import { HELD_HREF_ATTR, HELD_LINKS, frameLinkAddress, releaseFrameLinks, rerouteFrameLinks } from "@/lib/email-frame-links";
import { onLinkChecksChange } from "@/lib/link-check-changes";
import { gateMessageLink } from "@/lib/link-gate-holder";
import { applyNewTabToAnchor, isOpenableLinkHref } from "@/lib/email-links";
import { linkCheckActive, linkText, resolveExternalLink } from "@/lib/plugin-hook-result";
import { isPlainLinkClick, openCheckedLink } from "@/lib/sidebar-app-links";
import { requestInternalMailto } from "@/lib/protocol-handlers/mailto";
import { mentionFromLink } from "@/lib/recipient-mentions";
import { setupQuoteCollapse } from "@/lib/quote-collapse";
import { applyMailTextSize } from "@/lib/mail-reading";
import { pauseAnimatedImages } from "@/lib/animated-images";
import type { CidPart } from "@/lib/cid-part-link";
import { EMAIL_DARK_CANVAS, applyEmailDarkMode, readSurfaceColor } from "@/lib/email-dark-mode";
import { measureEmailFrameHeight } from "@/lib/email-frame-height";
import { createFrameSizer } from "@/lib/email-frame-sizer";
import { forwardFrameKeys } from "@/lib/email-frame-keys";
import { fitEmailBodyWidth, type FitOptions } from "@/lib/email-fit-width";
import { blockMediaSaving } from "@/lib/device-frame";
import { useSettingsStore } from "@/stores/settings-store";
import type { MailReading } from "@/hooks/use-mail-reading";
import type { ExternalLinkContext } from "@/lib/plugin-types";
import type { CardAnchor } from "./recipient-popover";
import { watchBodySelection, type useReaderSelectionMenu } from "./reader-selection-menu";
import { ReaderLinkStatus, type WiredFrame } from "./reader-link-status";

/** An @mention clicked in the body, with its box in page coordinates. */
export interface BodyMention {
  email: string;
  anchor: CardAnchor;
}

interface EmailBodyFrameProps {
  frameRef: RefObject<HTMLIFrameElement | null>;
  /** The frame document (buildEmailFrameDocument). */
  srcDoc: string;
  title: string;
  emailId: string | undefined;
  style: CSSProperties;
  /** False under "No printing": the frame is left off a printout of the page as well. */
  printable: boolean;
  /** Our dark recolouring runs over the loaded body. */
  recolorDark: boolean;
  ownDarkStyles: boolean;
  /** External content may load: the recolouring may then read remote backgrounds. */
  remoteContentAllowed: boolean;
  reading: MailReading;
  /** How a mail wider than the frame is scaled to fit. */
  fit: FitOptions;
  /** "No downloads" (device policy), read when a picture is saved or dragged. */
  downloadsOffRef: RefObject<boolean>;
  selectionMenu: Pick<ReturnType<typeof useReaderSelectionMenu>, 'openRef'>;
  /** A click on a link at one of the message's own parts (a blob: URL, useCidBlobUrls). */
  onCidLink: (href: string) => void;
  /** Those parts by their blob: URL, to read an inline picture's bytes from. */
  cidParts: ReadonlyMap<string, CidPart>;
  /** The selected text as it changes. */
  onSelection?: (text: string) => void;
  /** An @mention link clicked in the body; null when a press elsewhere in the body closes its card. */
  onMention?: (mention: BodyMention | null) => void;
  /** The document of this srcDoc is wired up. */
  onReady?: (doc: Document, srcDoc: string) => void;
  /** The height the frame was given. */
  onHeight?: (height: number) => void;
}

/** One document and the frame it is in. */
interface FrameDocument {
  id: number;
  srcDoc: string;
  title: string;
  style: CSSProperties;
}

/** A frame still being set up: laid out at its width, out of sight and without a place of its own. */
const SETTING_UP: CSSProperties = { position: 'absolute', insetInlineStart: 0, top: 0, visibility: 'hidden', minHeight: 0, maxHeight: '1px' };

/**
 * A sanitized message body in its sandboxed iframe, wired up once its
 * document has parsed: link gate, quoted-text toggle, text size, dark
 * recolouring, fit to width, height, selection and the keyboard shortcuts.
 * The reader and every unfolded conversation message render their body
 * through this. Another document gets a frame of its own, and the one on
 * screen stays until that is wired: a frame that loads is empty, and in dark
 * mode hidden, for a few frames, which flashed on every step to another message.
 */
export function EmailBodyFrame({
  frameRef,
  srcDoc,
  title,
  emailId,
  style,
  printable,
  recolorDark,
  ownDarkStyles,
  remoteContentAllowed,
  reading,
  fit,
  downloadsOffRef,
  selectionMenu,
  onCidLink,
  cidParts,
  onSelection,
  onMention,
  onReady,
  onHeight,
}: EmailBodyFrameProps) {
  const t = useTranslations('email_viewer');
  const [wired, setWired] = useState<WiredFrame | null>(null);
  const [docs, setDocs] = useState<{ current: FrameDocument; outgoing: FrameDocument | null }>(() => ({ current: { id: 0, srcDoc, title, style }, outgoing: null }));
  const { current, outgoing } = docs;
  // The frame that was wired last: only what was on screen is worth keeping there.
  const wiredIdRef = useRef(-1);
  if (current.srcDoc !== srcDoc) {
    setDocs({
      current: { id: current.id + 1, srcDoc, title, style },
      outgoing: wiredIdRef.current === current.id ? current : outgoing,
    });
  }
  const outgoingRef = useRef(outgoing);
  outgoingRef.current = outgoing;
  const reveal = useCallback((iframe: HTMLIFrameElement) => {
    wiredIdRef.current = Number(iframe.dataset.frame);
    if (!outgoingRef.current) return;
    // At once: a commit later the header would be a frame further ahead of the body.
    flushSync(() => setDocs((prev) => ({ ...prev, outgoing: null })));
  }, []);
  // Read by the setup below, which runs from observers wired once per
  // document; the srcDoc changes with the reading settings' frameKey, so a
  // new setting rebuilds the document anyway.
  const readingRef = useRef(reading);
  readingRef.current = reading;
  // Scale-to-fit, held in a ref because the measurement runs from observers
  // wired up once per document: a plain closure would keep fitting (or not)
  // across a rotation or a pane resize that crossed the breakpoint.
  const fitRef = useRef(fit);
  fitRef.current = fit;
  const emailIdRef = useRef(emailId);
  emailIdRef.current = emailId;
  const callbacksRef = useRef({ onHeight, onReady });
  callbacksRef.current = { onHeight, onReady };

  // Tracks which parsed document we've already wired up, so setup runs exactly
  // once per srcDoc even though both the readiness poll below and the iframe
  // 'load' event can trigger it.
  const initializedDocRef = useRef<Document | null>(null);
  const loadFiredRef = useRef(false);
  const latestSrcDocRef = useRef(srcDoc);
  // The document present at the instant srcDoc changed - i.e. the one about to
  // be torn down. contentDocument keeps pointing at it until the browser swaps
  // the new srcDoc in, so the poll skips it to avoid wiring up stale content.
  const staleDocRef = useRef<Document | null>(null);
  // Host-side observer on the iframe box itself: the in-document one watches
  // body, whose width scale-to-fit pins to the content width, so a viewport
  // change (rotation, pane resize) would otherwise never re-fit. Kept in a ref
  // so each srcDoc replaces the previous one instead of stacking observers.
  const frameSizeObserverRef = useRef<ResizeObserver | null>(null);
  useEffect(() => () => frameSizeObserverRef.current?.disconnect(), []);
  // The wired document's subscription to link checks coming and going.
  const linkChecksUnsubscribeRef = useRef<(() => void) | null>(null);
  useEffect(() => () => linkChecksUnsubscribeRef.current?.(), []);
  useLayoutEffect(() => {
    latestSrcDocRef.current = srcDoc;
    initializedDocRef.current = null;
    loadFiredRef.current = false;
    // Runs during commit, before the browser processes the new srcDoc, so
    // contentDocument here is still the outgoing document.
    staleDocRef.current = frameRef.current?.contentDocument ?? null;
  }, [srcDoc, frameRef]);

  const wire = useCallback((loaded: boolean) => {
    const iframe = frameRef.current;
    if (!iframe) return;
    try {
      const doc = iframe.contentDocument;
      if (!doc?.body) return;
      // The poll ignores the outgoing document, a transient about:blank (a
      // fresh srcDoc document reports URL 'about:srcdoc'), and anything that
      // hasn't finished parsing yet. What fires load has loaded.
      if (!loaded && (doc === staleDocRef.current || doc.URL !== 'about:srcdoc' || doc.readyState === 'loading')) return;
      // Firefox returns null from getComputedStyle while the iframe (or an
      // ancestor, e.g. mvAwaitingConversation, mvOpenFolded, or an inactive
      // Pro tab) is display:none. Wait until the frame has a presentation so
      // dark mode, text scaling and height measurement read computed styles.
      if (doc.defaultView && !doc.defaultView.getComputedStyle(doc.documentElement)) return;
      if (initializedDocRef.current === doc) return;
      initializedDocRef.current = doc;

      // Each set-up step runs on its own, so one that throws on some mail
      // leaves the others working. Any failure keeps the links held: they
      // only get an address once the gate is on and every step held.
      let setUp = true;
      const step = (run: () => void) => {
        try { run(); } catch { setUp = false; }
      };
      let applyHeight = (force?: boolean) => { void force; };

      step(() => {
        // Animated images as a still frame with a Play button. Before the
        // link gate below: its click listener has to see the button first.
        if (readingRef.current.pauseImages) {
          pauseAnimatedImages(doc, { play: t('play_animation'), pause: t('pause_animation') }, {
            blobOf: (url) => cidParts.get(url)?.blob,
          });
        }
      });

      // The link gate, before any link has an address (they are held in the
      // frame's HTML, see lib/email-frame-links.ts).
      step(() => {
        // Plugin intercept: let plugins cancel or rewrite external links inside
        // the email body before navigation happens. Bound on the iframe doc so
        // it survives later DOM mutations.
        const onLinkClick = async (ev: MouseEvent) => {
          // Other buttons than the middle one are left alone.
          if (ev.type === 'auxclick' && ev.button !== 1) return;
          const targetEl = (ev.target as Element | null)?.closest?.(`a[href], area[href], ${HELD_LINKS}`) as HTMLAnchorElement | HTMLAreaElement | null;
          if (!targetEl) return;
          // A held link's address is private (releaseFrameLinks): it has no
          // href, or the open-link page's, and only this listener opens it,
          // for a middle click too. A link with its own address opens on a
          // middle click by itself, through the link check while one listens.
          const held = targetEl.hasAttribute(HELD_HREF_ATTR);
          if (ev.type === 'auxclick' && !held && !linkCheckActive()) return;
          const href = frameLinkAddress(targetEl);
          if (!href || href.startsWith('#')) return;
          if (/^mailto:/i.test(href)) {
            const mention = onMention ? mentionFromLink(targetEl as HTMLElement) : null;
            if (mention) {
              ev.preventDefault();
              ev.stopPropagation();
              // The link's box is in the iframe's coordinates.
              const frame = iframe.getBoundingClientRect();
              const box = targetEl.getBoundingClientRect();
              onMention!({
                email: mention.email,
                anchor: { top: frame.top + box.top, bottom: frame.top + box.bottom, left: frame.left + box.left },
              });
              return;
            }
            // Write it here, like any other address in the app; the mail page
            // asks onMailtoIntercept first. Not taken (no recipient, nobody
            // listening): the browser's own handling stays.
            if (requestInternalMailto(href)) {
              ev.preventDefault();
              ev.stopPropagation();
            }
            return;
          }
          ev.preventDefault();
          ev.stopPropagation();
          // A link at a cid: part now carries the blob: URL we minted for it.
          // Blob URLs inherit our origin, so it goes through the same
          // preview/download gate as an attachment chip rather than
          // window.open() (GHSA-xvjh-v9c6-qcvc).
          if (href.startsWith('blob:')) {
            onCidLink(href);
            return;
          }
          // Only web links and external protocol handlers may be opened;
          // data:, unresolved cid: and relative paths would land inside our
          // own origin.
          if (!isOpenableLinkHref(href)) return;
          const ctx: ExternalLinkContext = {
            href,
            target: targetEl.getAttribute('target') ?? undefined,
            emailId,
            text: linkText(targetEl),
          };
          // A plugin returns false to stop the link or { href } to send it
          // somewhere else (a web address only).
          const plain = isPlainLinkClick(ev);
          const target = await resolveExternalLink(ctx);
          // A link to an admin inline app (a chat's permalink) opens that app
          // in its pane, as its rail button does, at that address; with a
          // modifier key, a new tab as before.
          if (target) openCheckedLink(target, plain);
        };
        doc.addEventListener('click', onLinkClick, true);
        doc.addEventListener('auxclick', onLinkClick, true);
        // A link to a message part has no href, so Enter doesn't click it by itself.
        doc.addEventListener('keydown', (ev) => {
          if (ev.key !== 'Enter') return;
          const link = (ev.target as Element | null)?.closest?.(HELD_LINKS) as HTMLElement | null;
          if (!link || link.hasAttribute('href')) return;
          ev.preventDefault();
          link.click();
        }, true);
      });

      step(() => {
        // Set up the quoted-text toggle before the first height measurement.
        // Force a new measurement on clicks: folding can leave scrollHeight
        // pinned to the old viewport, which the size cache would skip.
        setupQuoteCollapse(doc, {
          show: t('show_quoted_text'),
          hide: t('hide_quoted_text'),
        }, () => applyHeight(true), { always: useSettingsStore.getState().alwaysCollapseQuotes });
      });
      step(() => {
        // Text size and minimum size (Settings > Accessibility), before the
        // height wiring so the first measurement is already at the new size.
        // With the app's styles in charge, sizes come from that stylesheet
        // and the pass only takes out justified text.
        applyMailTextSize(doc, {
          factor: readingRef.current.textFactor,
          minPx: readingRef.current.minFontSize,
          unjustify: readingRef.current.overrideStyles,
          sizesFromCss: readingRef.current.overrideStyles,
        });
      });
      step(() => {
        // Before the height wiring and after the quote toggle exists, so the
        // toggle is converted too. Reads the mail's computed colours and
        // un-hides the body when done.
        if (recolorDark) {
          applyEmailDarkMode(doc, {
            remoteContentAllowed,
            canvas: readSurfaceColor(iframe, EMAIL_DARK_CANVAS),
            ownDarkStyles,
          });
        }
      });
      step(() => {
        // Auto-resize iframe to fit content
        // measureEmailFrameHeight reads the content, not the frame: the root's
        // scrollHeight alone never shrinks below the frame's height (#1474).
        // Re-measuring is not free: the fit first clears its own transform and
        // width, which dirties the layout, so the read after it lays the whole
        // mail out again. createFrameSizer reads the cheap scroll sizes first
        // and only pays for the full pass when something changed.
        const sizeFrame = createFrameSizer({
          sizes: () => ({
            width: Math.max(doc.body.scrollWidth, doc.documentElement.scrollWidth),
            height: Math.max(doc.documentElement.scrollHeight, doc.body.scrollHeight),
            viewport: doc.documentElement.clientWidth,
          }),
          fit: () => fitEmailBodyWidth(doc, fitRef.current),
          measure: () => measureEmailFrameHeight(doc),
          write: (height) => {
            iframe.style.height = height + 'px';
            if (frameRef.current === iframe) callbacksRef.current.onHeight?.(height);
          },
          fitEnabled: () => fitRef.current.enabled !== false,
        });
        applyHeight = (force = false) => {
          if (iframe.contentDocument !== doc) return; // navigated away; stale
          sizeFrame(force);
        };
        // Forced: when the body shrinks (a folded quote), the scroll height
        // stays pinned to the old viewport and the size cache would skip the
        // re-measure. The quote toggle's own callback does not run in Safari.
        const resizeObserver = new ResizeObserver(() => applyHeight(true));
        resizeObserver.observe(doc.body);
        // Re-fit when the iframe itself changes width. Height-only changes are
        // our own applyHeight writing back, so they're ignored - re-entering on
        // those would spin the observer. Read width from the observer entry so
        // we never force a layout on the outer document via iframe.clientWidth.
        let lastFrameWidth: number | null = null;
        frameSizeObserverRef.current?.disconnect();
        const frameObserver = new ResizeObserver((entries) => {
          if (iframe.contentDocument !== doc) return;
          const nextWidth = Math.round(entries[entries.length - 1]?.contentRect.width ?? 0);
          if (lastFrameWidth === null) {
            lastFrameWidth = nextWidth;
            return;
          }
          if (nextWidth === lastFrameWidth) return;
          lastFrameWidth = nextWidth;
          applyHeight(true);
        });
        frameObserver.observe(iframe);
        frameSizeObserverRef.current = frameObserver;
        applyHeight(true);
        // The ResizeObserver only fires on body's border box; a content overflow
        // that grows scrollHeight without resizing that box (e.g. a height:100%
        // wrapper, or images that reflow the layout after onload) is otherwise
        // missed and the iframe stays short. Re-measure on a fixed cadence over a
        // short settle window, then stop — a self-clearing catch-all that does
        // not depend on image load/error events firing (blocked images may fire
        // neither). Cheap: ~12 scrollHeight reads, no early-stop heuristic to
        // mis-trigger on a brief-stable-then-grow reflow.
        // The page's own window, held here: a frame torn down meanwhile (a
        // closed reader, the end of a test) leaves no global to reach for.
        const win = window;
        const poll = win.setInterval(() => {
          if (iframe.contentDocument !== doc) { win.clearInterval(poll); return; }
          applyHeight();
        }, 200);
        win.setTimeout(() => win.clearInterval(poll), 2400);
      });
      step(() => callbacksRef.current.onReady?.(doc, latestSrcDocRef.current));
      step(() => {
        // Hide images that fail to load (dead/mixed-content/unreachable external
        // URLs) rather than leaving the browser's broken-image placeholder and
        // alt text, which read as stray label text in an otherwise image-only
        // email (e.g. a blocked "logo" alt). Blocked images already carry a 1x1
        // transparent pixel (naturalWidth 1) and display:none, so they're skipped.
        const hideIfBroken = (img: HTMLImageElement) => {
          if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) {
            img.style.display = 'none';
          }
        };
        doc.querySelectorAll('img').forEach((el) => {
          const img = el as HTMLImageElement;
          if (img.complete) {
            hideIfBroken(img);
          } else {
            img.addEventListener('error', () => { img.style.display = 'none'; }, { once: true });
            img.addEventListener('load', () => hideIfBroken(img), { once: true });
          }
        });
      });
      step(() => {
        // A press in the body closes a mention's card. The page never sees
        // it: the focus is already inside the iframe, so there is no blur.
        if (onMention) doc.addEventListener('mousedown', () => onMention(null), true);
      });
      step(() => {
        // "No downloads": the message's own pictures can't be saved or dragged out either.
        blockMediaSaving(doc, () => downloadsOffRef.current);
      });
      step(() => {
        // Selected text, for the side panel, the onTextSelectionChange hook
        // and the right-click menu plugins may add entries to.
        watchBodySelection(doc, iframe, {
          emailId,
          onSelection: onSelection ? (text) => { if (iframe.contentDocument === doc) onSelection(text); } : undefined,
          onContextMenu: (point, text, link) => selectionMenu.openRef.current(point, { emailId: emailIdRef.current, text, link }),
        });
      });
      step(() => {
        // j, k, e and the other shortcuts keep working after a click into the body.
        forwardFrameKeys(doc, iframe);
      });

      // The links come alive last, once the gate is on and everything above
      // held. Where the browser won't run the gate's listener (WebKit), web
      // links go through the open-link page instead (lib/email-frame-links.ts).
      if (setUp) {
        const mode = releaseFrameLinks(doc, gateMessageLink(emailId));
        // A direct link already has the browser's status and menu. Wiring
        // that common case must not schedule another render of the frame.
        const frameSrc = latestSrcDocRef.current;
        let showingStatus = false;
        const syncStatus = () => {
          const needed = mode === "routed" || linkCheckActive();
          if (showingStatus === needed) return;
          showingStatus = needed;
          setWired(needed ? { iframe, doc, mode, srcDoc: frameSrc } : null);
        };
        syncStatus();
        // Second pass over the rendered iframe DOM (the hook above only sees
        // DOMPurify's output); http(s) → new tab, other schemes left in place.
        doc.querySelectorAll('a, area').forEach(applyNewTabToAnchor);
        // A link check that registers later (or goes away) reaches this
        // frame's links too: "Open in new tab" and a drag meet it as well.
        linkChecksUnsubscribeRef.current?.();
        linkChecksUnsubscribeRef.current = onLinkChecksChange(() => {
          if (iframe.contentDocument !== doc || latestSrcDocRef.current !== frameSrc) return;
          rerouteFrameLinks(doc, gateMessageLink(emailId));
          doc.querySelectorAll('a, area').forEach(applyNewTabToAnchor);
          syncStatus();
        });
      }
    } catch {
      // Cross-origin restrictions - iframe will still display content
    }
    reveal(iframe);
  }, [frameRef, recolorDark, ownDarkStyles, remoteContentAllowed, emailId, t, onCidLink, cidParts, onSelection, onMention, selectionMenu.openRef, downloadsOffRef, reveal]);

  // Wire up the iframe as soon as its sandboxed document has parsed, rather than
  // waiting for the iframe 'load' event. 'load' also waits on every subresource,
  // so a single unreachable remote image (server accepts the TCP connection but
  // never responds) stalls it for the browser's ~60s timeout - freezing the body
  // at its placeholder height that entire time. The parsed DOM we need for
  // height, links and dark-mode is ready long before images resolve. Poll the
  // fresh document's readyState because a sandbox without allow-scripts can't
  // postMessage a DOMContentLoaded signal out, and the onLoad handler is
  // idempotent per document so it stays a harmless backstop. Checked every
  // frame: the body stays hidden until it is wired (dark mode), so a coarser
  // poll showed an empty pane for a few frames on every open.
  useEffect(() => {
    const iframe = frameRef.current;
    if (!iframe) return;
    let readyPoll = 0;
    const check = () => {
      wire(loadFiredRef.current);
      if (!initializedDocRef.current) readyPoll = window.requestAnimationFrame(check);
    };
    readyPoll = window.requestAnimationFrame(check);
    // Safety stop: the 'load' backstop and the visibility observer below cover
    // anything the poll misses (including a frame hidden under display:none in
    // Firefox until its container becomes visible again).
    const stop = window.setTimeout(() => window.cancelAnimationFrame(readyPoll), 15000);
    let revealObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      revealObserver = new ResizeObserver(() => {
        if (iframe.contentDocument !== initializedDocRef.current) {
          wire(loadFiredRef.current);
        }
      });
      revealObserver.observe(iframe);
    }
    return () => {
      window.cancelAnimationFrame(readyPoll);
      window.clearTimeout(stop);
      revealObserver?.disconnect();
    };
  }, [srcDoc, wire, frameRef]);

  return (
    <>
    {outgoing && (
      <iframe
        key={outgoing.id}
        data-frame={outgoing.id}
        srcDoc={outgoing.srcDoc}
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        title={outgoing.title}
        className="w-full border-0 block print:hidden"
        scrolling="no"
        style={outgoing.style}
        inert
      />
    )}
    <iframe
      key={current.id}
      data-frame={current.id}
      ref={frameRef}
      srcDoc={srcDoc}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      title={title}
      className={printable ? "w-full border-0 block" : "w-full border-0 block print:hidden"}
      scrolling="no"
      style={outgoing ? { ...style, ...SETTING_UP } : style}
      onLoad={() => {
        loadFiredRef.current = true;
        wire(true);
      }}
    />
    {wired?.srcDoc === srcDoc && <ReaderLinkStatus frame={wired} />}
    </>
  );
}
