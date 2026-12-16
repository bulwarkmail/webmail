"use client";

import type { ComponentProps, MouseEvent } from "react";
import { Check } from "@/components/icons";
import { Avatar } from "@/components/ui/avatar";
import { cn } from "@/lib/cn";

type SelectableAvatarProps = ComponentProps<typeof Avatar> & {
  /** Whether the underlying message/thread is currently selected. */
  checked: boolean;
  /**
   * Toggle selection. The wrapper stops propagation so the row is not opened.
   * Receives the click event so callers can honour shift-click range selection.
   */
  onToggle: (e: MouseEvent<HTMLButtonElement>) => void;
  /** Accessible label for the selection control. */
  selectLabel?: string;
};

/**
 * Avatar that doubles as a selection control, Thunderbird-style: clicking the
 * avatar toggles the message/thread into the current selection instead of
 * opening it. Hovering or focusing it from the keyboard swaps the avatar for
 * an empty circle the size of the list's select-all box, on the row's own
 * background, and the filled check stands for a selected row only.
 */
export function SelectableAvatar({
  checked,
  onToggle,
  selectLabel,
  className,
  ...avatarProps
}: SelectableAvatarProps) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={selectLabel}
      onClick={(e) => {
        e.stopPropagation();
        onToggle(e);
      }}
      className={cn(
        "group/select relative shrink-0 rounded-full outline-none",
        className,
      )}
    >
      <span
        data-testid="avatar-face"
        className={cn(
          "block transition-opacity duration-150",
          !checked && "group-hover/select:opacity-0 group-focus-visible/select:opacity-0",
        )}
      >
        <Avatar {...avatarProps} />
      </span>
      {checked ? (
        <span
          aria-hidden
          data-testid="avatar-check"
          className="absolute inset-0 flex items-center justify-center rounded-full bg-primary text-primary-foreground"
        >
          <Check className="h-4 w-4" />
        </span>
      ) : (
        <span
          aria-hidden
          data-testid="avatar-check-hover"
          className="absolute inset-0 flex items-center justify-center rounded-full bg-foreground/10 opacity-0 transition-opacity duration-150 group-hover/select:opacity-100 group-focus-visible/select:opacity-100"
        >
          <span className="h-[18px] w-[18px] rounded-full border-2 border-muted-foreground" />
        </span>
      )}
    </button>
  );
}
