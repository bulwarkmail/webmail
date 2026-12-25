"use client";

import { useState, type ComponentProps } from "react";
import { Input } from "@/components/ui/input";

type NumberInputProps = Omit<ComponentProps<typeof Input>, "type" | "value" | "defaultValue" | "onChange" | "min" | "max"> & {
  value: number | undefined;
  /** Gets only numbers within the limits. */
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  /** Whole numbers only (the default). */
  integer?: boolean;
};

/**
 * A number field that can be emptied and retyped: what is typed stays as it
 * is, a number within the limits is handed on at once, and one outside them
 * is corrected when the field is left. Left empty, it shows its value again.
 */
export function NumberInput({ value, onChange, min = -Infinity, max = Infinity, integer = true, onBlur, ...props }: NumberInputProps) {
  const [text, setText] = useState<string | null>(null);
  const parse = (raw: string) => {
    if (raw.trim() === "" || !Number.isFinite(Number(raw))) return null;
    return integer ? Math.round(Number(raw)) : Number(raw);
  };
  return (
    <Input
      {...props}
      type="number"
      min={Number.isFinite(min) ? min : undefined}
      max={Number.isFinite(max) ? max : undefined}
      value={text ?? value ?? ""}
      onChange={(e) => {
        setText(e.target.value);
        const n = parse(e.target.value);
        if (n !== null && n >= min && n <= max && n !== value) onChange(n);
      }}
      onBlur={(e) => {
        const n = text === null ? null : parse(text);
        setText(null);
        if (n !== null) {
          const corrected = Math.min(max, Math.max(min, n));
          if (corrected !== value) onChange(corrected);
        }
        onBlur?.(e);
      }}
    />
  );
}
