"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Check, X } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { nameSelectionRange } from "@/components/ui/prompt-dialog";
import { firstStrongDirection } from "@/lib/bidi";
import { cn } from "@/lib/cn";
import { toast } from "@/stores/toast-store";

export interface InlineNameFieldProps {
  /** What a screen reader calls the field; names the parent ("New folder in Archive"). */
  label: string;
  /** The name it has now. Saving it unchanged only closes the field. */
  defaultValue?: string;
  placeholder?: string;
  /** Checks the trimmed name (with `suffix`) as it is typed: the text to show under the field, or null. */
  validate?: (name: string) => string | null;
  /**
   * Saves the trimmed name. Resolves with nothing once it is saved, or with the text to
   * show under the field when it couldn't be: the field then stays, with what was typed.
   */
  onSave: (name: string) => Promise<string | null | void> | string | null | void;
  /** Saved or cancelled: unmount the field. */
  onClose: () => void;
  /** Select only the part before the last dot, for file names. */
  selectBaseName?: boolean;
  /** Fixed text after the field (a file's extension). `onSave` gets the name without it. */
  suffix?: string;
  /** False: a click elsewhere, or its list going away, cancels instead of saving. For a name that sets more off than itself. */
  saveElsewhere?: boolean;
  /** Drawn before the field, as in the row it stands for. Not on phones, where the field needs the room. */
  icon?: ReactNode;
  /** Where the row's icon starts, as a CSS length: lines the field up with the list. Not on phones. */
  indent?: string;
  /** Gets the focus when the field is gone. Default: what had it before. */
  returnFocusTo?: () => HTMLElement | null | undefined;
  className?: string;
  testId?: string;
}

/**
 * A name typed in the list it belongs to: a new folder, or one being renamed.
 *
 * Enter saves, Escape cancels. A click elsewhere saves a valid name and cancels
 * otherwise. On touch there is a check and a cross. Mount it only while it asks:
 *
 * ```tsx
 * {creating && <InlineNameField label={…} validate={…} onSave={create} onClose={() => setCreating(false)} />}
 * ```
 */
export function InlineNameField({
  label, defaultValue = "", placeholder, validate, onSave, onClose, selectBaseName = false, suffix = "", saveElsewhere = true,
  icon, indent, returnFocusTo, className, testId,
}: InlineNameFieldProps) {
  const t = useTranslations("confirm_dialog");
  const errorId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(defaultValue);
  const [refused, setRefused] = useState<{ name: string; reason: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const done = useRef(false);
  const busy = useRef(false);
  const mounted = useRef(true);

  const name = value.trim();
  const unchanged = name === defaultValue.trim();
  const invalid = name && !unchanged ? validate?.(name + suffix) ?? null : null;
  const error = invalid ?? (refused?.name === name ? refused.reason : null);

  const closed = useRef(false);
  const close = () => {
    done.current = true;
    if (closed.current) return;
    closed.current = true;
    onClose();
  };
  const save = async () => {
    if (busy.current || done.current || invalid) return;
    if (!name || unchanged) return close();
    busy.current = true;
    setSaving(true);
    try {
      const reason = await onSave(name);
      if (!reason) return close();
      if (!mounted.current) {
        // Its list went away while it was sent.
        toast.error(reason);
        return close();
      }
      setRefused({ name, reason });
      // Still there to correct, unless the user has gone on to something else.
      const active = document.activeElement;
      if (!active || active === document.body) inputRef.current?.focus();
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  // Its list went away with the field in it (a drawer closed by a press outside): that is
  // a click elsewhere too, so the name typed is not lost.
  const leave = () => {
    if (!saveElsewhere || busy.current || done.current || !name || unchanged || invalid || refused?.name === name) return;
    done.current = true;
    void Promise.resolve(onSave(name)).then((reason) => { if (reason) toast.error(reason); });
  };

  const latest = useRef({ close, leave, returnFocusTo });
  useLayoutEffect(() => {
    latest.current = { close, leave, returnFocusTo };
  });

  // Before a menu it was opened from gives the focus back, and within the tap: a phone
  // brings up its keyboard only then.
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    input.focus({ preventScroll: true });
    input.setSelectionRange(...nameSelectionRange(input.value, selectBaseName));
    rootRef.current?.scrollIntoView?.({ block: "nearest" });
    const ref = latest;
    mounted.current = true;
    return () => {
      mounted.current = false;
      ref.current.leave();
      // Whoever asked for the name has to know that nobody types it any more. A tick later,
      // as the field may only be drawn again.
      setTimeout(() => { if (!mounted.current && !busy.current) ref.current.close(); }, 0);
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (active && active !== document.body) return;
        const target = ref.current.returnFocusTo?.() ?? before;
        if (target?.isConnected) target.focus();
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as it appears
  }, []);

  // The on-screen keyboard takes the lower half of the window: keep the field above it.
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const reveal = () => {
      if (rootRef.current?.contains(document.activeElement)) rootRef.current.scrollIntoView?.({ block: "center" });
    };
    viewport.addEventListener("resize", reveal);
    return () => viewport.removeEventListener("resize", reveal);
  }, []);

  // On the element itself, not through React: an Escape handler on something around the
  // field (a drawer, a card) would close that first.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      latest.current.close();
    };
    root.addEventListener("keydown", onKeyDown);
    return () => root.removeEventListener("keydown", onKeyDown);
  }, []);

  const onKeyDown = (e: KeyboardEvent) => {
    // The list around it moves with the arrows and letters.
    if (e.key !== "Tab") e.stopPropagation();
    if (e.target !== inputRef.current || e.key !== "Enter" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    if (!e.repeat) void save();
  };
  const onBlur = (e: FocusEvent) => {
    if (e.relatedTarget && e.currentTarget.contains(e.relatedTarget as Node)) return;
    // Another window or tab came to the front: the field is still the one in use.
    if (!document.hasFocus()) return;
    if (busy.current) return;
    if (invalid || !saveElsewhere) close();
    // Refused as it is: it stays to be corrected instead of being sent again.
    else if (refused?.name !== name) void save();
  };
  const keepFocus = (e: { preventDefault: () => void }) => e.preventDefault();

  return (
    <div
      ref={rootRef}
      data-inline-name=""
      data-testid={testId}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      className={cn("w-full py-0.5 pe-2 max-md:px-2 md:ps-[var(--name-indent)] text-foreground", className)}
      style={{ "--name-indent": indent ?? "0.5rem" } as CSSProperties}
    >
      <div className="flex items-center gap-2" dir={suffix ? firstStrongDirection(value) ?? undefined : undefined}>
        {icon && <span className="shrink-0 max-md:hidden" aria-hidden="true">{icon}</span>}
        <Input
          ref={inputRef}
          type="text"
          aria-label={label}
          value={value}
          placeholder={placeholder}
          onChange={(e) => setValue(e.target.value)}
          readOnly={saving}
          aria-busy={saving || undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          autoComplete="off"
          enterKeyHint="done"
          // 16px on phones: iOS zooms into a smaller field.
          className={cn("h-8 min-w-0 flex-1 px-2 py-1 max-md:h-11 max-md:text-base", error && "border-destructive focus-visible:border-destructive")}
        />
        {suffix && <span className="max-w-[50%] shrink-0 truncate text-sm text-muted-foreground" dir="auto">{suffix}</span>}
        <span className="hidden shrink-0 max-md:flex pointer-coarse:flex">
          <IconButton label={t("confirm")} className="size-11" disabled={saving || !name || !!invalid} onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={() => void save()}>
            <Check className="size-5" />
          </IconButton>
          <IconButton label={t("cancel")} className="size-11" onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={close}>
            <X className="size-5" />
          </IconButton>
        </span>
      </div>
      {error && (
        <p id={errorId} role="alert" className={cn("mt-1 px-1 text-xs text-destructive wrap-anywhere", icon && "md:ps-7")}>{error}</p>
      )}
    </div>
  );
}
