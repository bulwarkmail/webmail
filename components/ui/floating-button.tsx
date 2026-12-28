"use client";

import type { ComponentProps } from "react";
import { Plus } from "@/components/icons";
import { Button } from "@/components/ui/button";

/** Where a phone's create button floats and how big it is: as tall as Mail's Compose (components/mail/floating-compose-button.tsx). */
export const FLOATING_BUTTON_CLASS = "absolute bottom-4 end-4 z-30 h-14 w-14 rounded-full shadow-lg";

/** The create button of an app on a phone, over its list. */
export function FloatingCreateButton({ label, ...props }: { label: string } & Omit<ComponentProps<typeof Button>, "children" | "className">) {
  return (
    <Button className={FLOATING_BUTTON_CLASS} aria-label={label} title={label} {...props}>
      <Plus className="h-6 w-6" />
    </Button>
  );
}
