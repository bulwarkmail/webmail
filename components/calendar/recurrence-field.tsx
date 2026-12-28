"use client";

import { useState, useCallback, useRef, useMemo } from "react";
import { useTranslations, useLocale } from "next-intl";
import type { CalendarRecurrenceRule } from "@/lib/jmap/types";
import { buildRecurrenceSummary, isSimpleRecurrenceRule } from "./recurrence-editor";
import { createRecurrenceRule } from "@/lib/recurrence-rule";

export type RecurrenceOption = "none" | "daily" | "weekly" | "monthly" | "yearly" | "custom";

export function useRecurrenceField(rule: CalendarRecurrenceRule | undefined) {
  const t = useTranslations("calendar");
  const locale = useLocale();
  const [recurrence, setRecurrence] = useState<RecurrenceOption>(() => {
    if (!rule) return "none";
    return isSimpleRecurrenceRule(rule) ? rule.frequency as RecurrenceOption : "custom";
  });
  const [customRule, setCustomRule] = useState<CalendarRecurrenceRule | null>(() =>
    rule && !isSimpleRecurrenceRule(rule) ? rule : null,
  );
  const [recurrenceTouched, setRecurrenceTouched] = useState(false);
  // The recurrence the editor opened with: a rule the user did not touch is
  // no change, however the server spells it.
  const initialRecurrenceRef = useRef({ recurrence, customRule });
  const [showRecurrenceEditor, setShowRecurrenceEditor] = useState(false);
  // Dropdown value to restore when the custom editor is cancelled without a saved rule.
  const recurrenceBeforeCustomRef = useRef<RecurrenceOption>("none");

  const handleRecurrenceEditorSave = useCallback((rule: CalendarRecurrenceRule) => {
    setCustomRule(rule);
    setRecurrence("custom");
    setRecurrenceTouched(true);
    setShowRecurrenceEditor(false);
  }, []);

  const handleRecurrenceEditorCancel = useCallback(() => {
    setShowRecurrenceEditor(false);
    if (!customRule) {
      setRecurrence(recurrenceBeforeCustomRef.current);
    }
  }, [customRule]);

  const customRuleSummary = useMemo(
    () => (customRule ? buildRecurrenceSummary(customRule, t, locale) : null),
    [customRule, t, locale]
  );
  const chooseRecurrence = (value: RecurrenceOption) => {
    setRecurrenceTouched(true);
    if (value === "custom") recurrenceBeforeCustomRef.current = recurrence;
    setRecurrence(value);
    setShowRecurrenceEditor(value === "custom");
  };
  /** Puts a choice back that was made before: a reset form, or one opened again. */
  const restoreRecurrence = useCallback((next: { recurrence: RecurrenceOption; customRule: CalendarRecurrenceRule | null; editing?: boolean }) => {
    const initial = initialRecurrenceRef.current;
    setRecurrence(next.recurrence);
    setCustomRule(next.customRule);
    setRecurrenceTouched(next.recurrence !== initial.recurrence || next.customRule !== initial.customRule);
    setShowRecurrenceEditor(next.editing ?? false);
  }, []);
  return {
    recurrence, customRule, initialRecurrenceRef, recurrenceTouched, chooseRecurrence, customRuleSummary,
    showRecurrenceEditor, setShowRecurrenceEditor, handleRecurrenceEditorSave, handleRecurrenceEditorCancel,
    restoreRecurrence,
  };
}

export function RecurrenceSelect({ id, field, className }: {
  id: string;
  field: ReturnType<typeof useRecurrenceField>;
  className: string;
}) {
  const t = useTranslations("calendar");
  return (
    <select
      id={id}
      value={field.recurrence}
      onChange={(e) => field.chooseRecurrence(e.target.value as RecurrenceOption)}
      className={className}
    >
      <option value="none">{t("recurrence.none")}</option>
      <option value="daily">{t("recurrence.daily")}</option>
      <option value="weekly">{t("recurrence.weekly")}</option>
      <option value="monthly">{t("recurrence.monthly")}</option>
      <option value="yearly">{t("recurrence.yearly")}</option>
      <option value="custom">{field.customRuleSummary || t("recurrence.custom")}</option>
    </select>
  );
}

export function selectedRecurrenceRule(
  choice: RecurrenceOption, customRule: CalendarRecurrenceRule | null,
): CalendarRecurrenceRule | null {
  if (choice === "none") return null;
  return choice === "custom" ? customRule : createRecurrenceRule(choice);
}
