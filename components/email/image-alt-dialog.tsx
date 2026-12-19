"use client";

import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { AnchoredPopover, useIsPhoneViewport, type PopoverAnchorRect } from "@/components/ui/anchored-popover";

interface ImageAltDialogProps {
  isOpen: boolean;
  /** The image's alt text now: null when it has none, "" when it is decorative. */
  currentAlt: string | null;
  /** A preview of the image, so it's clear which one is meant. */
  src?: string;
  /** The new alt text; "" marks the image as decorative. */
  onSave: (alt: string) => void;
  onClose: () => void;
  anchorRect?: PopoverAnchorRect | null;
  anchorRef?: RefObject<HTMLElement | null>;
}

/**
 * Asks what an image shows, for people who can't see it. "Decorative"
 * gives it an empty alt, so screen readers skip it. Never fills in the
 * file name: "IMG_2041.png" tells nobody anything.
 */
export function ImageAltDialog({ isOpen, currentAlt, src, onSave, onClose, anchorRect, anchorRef }: ImageAltDialogProps) {
  const t = useTranslations("email_composer.image_alt");
  const tCommon = useTranslations("common");
  const isMobile = useIsPhoneViewport();
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(currentAlt ?? "");
  const [decorative, setDecorative] = useState(currentAlt === "");

  useEffect(() => {
    if (!isOpen) return;
    setText(currentAlt ?? "");
    setDecorative(currentAlt === "");
    if (anchorRect && !isMobile) {
      requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    }
  }, [isOpen, currentAlt, anchorRect, isMobile]);

  const trimmed = text.trim();
  const canSave = decorative || trimmed.length > 0;

  if (isOpen && anchorRect && !isMobile) {
    return (
      <AnchoredPopover
        anchorRect={anchorRect}
        anchorRef={anchorRef}
        onClose={onClose}
        label={t("title")}
        testId="image-alt-dialog"
        width={304}
        align="center"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!canSave) return;
            onSave(decorative ? "" : trimmed);
            onClose();
          }}
          className="p-3 space-y-2.5"
        >
          <div className="text-[0.6875rem] font-semibold uppercase tracking-wider text-muted-foreground">
            {t("title")}
          </div>
          <div className="space-y-1">
            <label htmlFor={`${id}-alt`} className="block text-xs font-medium text-muted-foreground">
              {t("label")}
            </label>
            <Input
              id={`${id}-alt`}
              ref={inputRef}
              type="text"
              value={decorative ? "" : text}
              disabled={decorative}
              onChange={(e) => setText(e.target.value)}
              className="h-8 text-sm"
            />
          </div>
          <label className="flex items-center gap-2 text-xs text-foreground">
            <input
              type="checkbox"
              checked={decorative}
              onChange={(e) => setDecorative(e.target.checked)}
              className="h-3.5 w-3.5"
            />
            {t("decorative")}
          </label>
          <div className="flex justify-end gap-1.5 pt-1">
            <Button type="button" variant="outline" size="xs" onClick={onClose}>
              {t("skip")}
            </Button>
            <Button type="submit" variant="default" size="xs" disabled={!canSave}>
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
      title={t("title")}
      description={t("hint")}
      showClose={false}
      initialFocus={inputRef}
      testId="image-alt-dialog"
      onSubmit={(e) => {
        e.preventDefault();
        if (!canSave) return;
        onSave(decorative ? "" : trimmed);
        onClose();
      }}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("skip")}
          </Button>
          <Button type="submit" variant="default" disabled={!canSave}>
            {tCommon("save")}
          </Button>
        </>
      }
    >
      {src && (
        // A data: or blob: preview of the image being described.
        <img src={src} alt="" className="mt-4 max-h-32 max-w-full rounded border border-border object-contain" />
      )}
      <label htmlFor={`${id}-alt`} className="mt-4 block text-sm font-medium text-foreground">
        {t("label")}
      </label>
      <Input
        id={`${id}-alt`}
        ref={inputRef}
        type="text"
        value={decorative ? "" : text}
        disabled={decorative}
        onChange={(e) => setText(e.target.value)}
        className="mt-1.5"
      />
      <label className="mt-3 flex items-center gap-2 text-sm text-foreground">
        <input
          type="checkbox"
          checked={decorative}
          onChange={(e) => setDecorative(e.target.checked)}
          className="h-4 w-4"
        />
        {t("decorative")}
      </label>
    </Dialog>
  );
}
