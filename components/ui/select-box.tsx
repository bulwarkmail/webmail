"use client";

import type { MouseEvent } from "react";
import { Check, Minus } from "@/components/icons";
import { TOUCH_HIT_AREA } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface SelectBoxProps {
  checked: boolean;
  /** Some but not all items selected (a list header's box). */
  mixed?: boolean;
  /**
   * Shown even without hover. Off, the box stays in its place but shows only
   * on hover of the row (`group`), with the keyboard in it, or on a touch
   * screen, where there is no hover (WCAG 2.4.7).
   */
  visible: boolean;
  onToggle: () => void;
  label: string;
  className?: string;
  /**
   * The row is an option of a listbox. The option carries the selection
   * there (aria-selected, Space on the row), and an option may not hold a
   * control of its own (WCAG 4.1.2), so the box is a pointer target only: it
   * takes no focus.
   */
  inOption?: boolean;
}

/**
 * The one checkbox of a list row or a list header, in Files and Contacts: the
 * only control that selects. Its click never reaches the row.
 */
export function SelectBox({ checked, mixed = false, visible, onToggle, label, className, inOption = false }: SelectBoxProps) {
  const shared = {
    role: "checkbox",
    "aria-checked": mixed ? "mixed" as const : checked,
    "aria-label": label,
    "data-item-action": true,
    onClick: (e: MouseEvent) => { e.stopPropagation(); onToggle(); },
    onDoubleClick: (e: MouseEvent) => e.stopPropagation(),
    className: cn(
      "w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-opacity",
      // A 44px hit area on touch, as every Button has (R1).
      TOUCH_HIT_AREA,
      checked || mixed ? "bg-primary border-primary text-primary-foreground" : "border-muted-foreground/50 bg-background",
      visible || checked || mixed ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
      inOption && "cursor-pointer",
      className,
    ),
  };
  const mark = checked ? <Check className="w-3 h-3" strokeWidth={3} /> : mixed && <Minus className="w-3 h-3" strokeWidth={3} />;
  return inOption
    ? <span {...shared} data-in-option="">{mark}</span>
    : <button type="button" {...shared}>{mark}</button>;
}
