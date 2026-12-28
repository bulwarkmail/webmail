"use client";

import { DateField } from "@/components/ui/date-field";
import { cn } from "@/lib/cn";

interface EventDateFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** The label for screen readers only, where the row's icon says what the field is. */
  hideLabel?: boolean;
  className?: string;
}

export function EventDateField({ id, label, value, onChange, hideLabel = false, className }: EventDateFieldProps) {
  const labelId = id + "-label";
  return (
    <div className={cn("relative", className)} data-event-date="">
      <label id={labelId} htmlFor={id} className={hideLabel ? "sr-only" : "mb-1 block text-sm font-medium"}>{label}</label>
      <DateField id={id} labelId={labelId} pickerLabel={label} value={value} onChange={onChange} clearable={false} />
    </div>
  );
}
