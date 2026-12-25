"use client";

import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { AnchoredPopover, useIsPhoneViewport, type PopoverAnchorRect } from "@/components/ui/anchored-popover";
import { isAllowedUri } from "@tiptap/extension-link";

/** "example.com:8443/x": a host and its port, where a scheme's name could stand. Not "tel:110". */
const HOST_WITH_PORT = /^(?!(?:tel|sms|callto|sip|sips|fax):)[a-z0-9.-]+:\d{1,5}(?:[/?#]|$)/i;

/** A typed address without a scheme ("example.com") becomes a web link. */
export function withLinkScheme(value: string): string {
  if (HOST_WITH_PORT.test(value)) return `https://${value}`;
  return /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith("#") || value.startsWith("/")
    ? value
    : `https://${value}`;
}

/**
 * Whether the editor's link takes the address as Save hands it over. It
 * drops a scheme it doesn't know and keeps an empty href (#1989). A Windows
 * path (R:\folder, \\server\share) would read as a scheme "R:" or, with
 * https:// put in front, as a web address.
 */
export function isLinkableAddress(address: string): boolean {
  if (/^(?:[a-z]:[\\/]|\\\\)/i.test(address)) return false;
  return !!isAllowedUri(withLinkScheme(address));
}

export interface LinkDialogProps {
  isOpen: boolean;
  onClose: () => void;
  /** `text` is what the link shows; empty means the address itself. */
  onSubmit: (link: { text: string; href: string }) => void;
  /** The selected text, or the link's own text when editing one. */
  defaultText: string;
  defaultHref: string;
  /** Offers "Remove link" when editing a link. */
  onRemove?: () => void;
  /** When set (desktop), renders as a compact bubble anchored at the selection or Link button. */
  anchorRect?: PopoverAnchorRect | null;
  anchorRef?: RefObject<HTMLElement | null>;
}

/**
 * Insert link (compose-p2-7): "Text" and "Link", as Gmail and Outlook ask. The
 * selection fills Text; with nothing selected the text (or the address) goes
 * in as a new link.
 */
export function LinkDialog({ isOpen, onClose, onSubmit, defaultText, defaultHref, onRemove, anchorRect, anchorRef }: LinkDialogProps) {
  const t = useTranslations("email_composer.toolbar");
  const tCommon = useTranslations("common");
  const isMobile = useIsPhoneViewport();
  const id = useId();
  const [text, setText] = useState(defaultText);
  const [href, setHref] = useState(defaultHref);
  const textRef = useRef<HTMLInputElement>(null);
  const hrefRef = useRef<HTMLInputElement>(null);
  // With text already there, the address is what is left to give.
  const firstField = defaultText ? hrefRef : textRef;

  useEffect(() => {
    if (!isOpen) return;
    setText(defaultText);
    setHref(defaultHref);
  }, [isOpen, defaultText, defaultHref]);

  // Addresses copied from file shares often keep their spaces: send them as
  // %20, as a browser does. Tabs and line breaks still can't be in a link.
  const address = href.trim().replace(/ +/g, (run) => "%20".repeat(run.length));
  const error = /\s/.test(address)
    ? t("link_invalid")
    : address && !isLinkableAddress(address) ? t("link_unsupported") : null;
  const canSubmit = address.length > 0 && !error;
  const errorId = `${id}-error`;

  const submit = (event?: React.FormEvent) => {
    event?.preventDefault();
    if (!canSubmit) return;
    try {
      onSubmit({ text, href: address });
    } finally {
      onClose();
    }
  };

  const title = defaultHref ? t("edit_link") : t("insert_link");

  if (isOpen && anchorRect && !isMobile) {
    return (
      <AnchoredPopover
        anchorRect={anchorRect}
        anchorRef={anchorRef}
        onClose={onClose}
        initialFocus={firstField}
        label={title}
        testId="link-popover"
        width={316}
        align="center"
      >
        <form onSubmit={submit} className="p-3 space-y-2.5">
          <div className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
            {title}
          </div>
          <div className="space-y-1">
            <label htmlFor={`${id}-text`} className="block text-xs font-medium text-muted-foreground">{t("link_text")}</label>
            <Input id={`${id}-text`} ref={textRef} type="text" value={text} onChange={(e) => setText(e.target.value)} className="h-8 text-sm" />
          </div>
          <div className="space-y-1">
            <label htmlFor={`${id}-href`} className="block text-xs font-medium text-muted-foreground">{t("link")}</label>
            <Input
              id={`${id}-href`}
              ref={hrefRef}
              type="text"
              value={href}
              onChange={(e) => setHref(e.target.value)}
              placeholder={t("link_address")}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              className={error ? "h-8 text-sm border-destructive focus-visible:border-destructive" : "h-8 text-sm"}
            />
            {error && (
              <p id={errorId} role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
          </div>
          <div className="flex items-center justify-end gap-1.5 pt-1">
            {onRemove && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="me-auto text-destructive hover:text-destructive"
                onClick={() => {
                  try {
                    onRemove();
                  } finally {
                    onClose();
                  }
                }}
              >
                {t("remove_link")}
              </Button>
            )}
            <Button type="button" variant="outline" size="xs" onClick={onClose}>
              {tCommon("cancel")}
            </Button>
            <Button type="submit" variant="default" size="xs" disabled={!canSubmit}>
              {tCommon("save")}
            </Button>
          </div>
        </form>
      </AnchoredPopover>
    );
  }

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      showClose={false}
      initialFocus={firstField}
      onSubmit={submit}
      footer={
        <>
          {onRemove && (
            <Button
              type="button"
              variant="ghost"
              className="me-auto"
              onClick={() => {
                try {
                  onRemove();
                } finally {
                  onClose();
                }
              }}
            >
              {t("remove_link")}
            </Button>
          )}
          <Button type="button" variant="outline" onClick={onClose}>
            {tCommon("cancel")}
          </Button>
          <Button type="submit" variant="default" disabled={!canSubmit}>
            {tCommon("save")}
          </Button>
        </>
      }
    >
      <div className="mt-4 space-y-3">
        <div className="space-y-1.5">
          <label htmlFor={`${id}-text`} className="block text-sm font-medium text-foreground">{t("link_text")}</label>
          <Input id={`${id}-text`} ref={textRef} type="text" value={text} onChange={(e) => setText(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <label htmlFor={`${id}-href`} className="block text-sm font-medium text-foreground">{t("link")}</label>
          <Input
            id={`${id}-href`}
            ref={hrefRef}
            type="text"
            value={href}
            onChange={(e) => setHref(e.target.value)}
            placeholder={t("link_address")}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            className={error ? "border-destructive focus-visible:border-destructive" : undefined}
          />
          {error && (
            <p id={errorId} role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
        </div>
      </div>
    </Dialog>
  );
}
