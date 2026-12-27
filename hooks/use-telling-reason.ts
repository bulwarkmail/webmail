"use client";

import { useCallback } from "react";
import { useLocale, useTranslations } from "next-intl";
import { exceedsLimit, type TellingReason } from "@/lib/jmap/not-told";

/** Codes with words of the app's own, and whether these name the people or the limit. */
const KNOWN: Record<string, "people" | "limit" | null> = {
  unreachable: null,
  refused: "people",
  unknownSender: null,
  uncertain: "people",
  notInvited: "people",
  noAddress: "people",
  over: null,
  tooMany: "limit",
  notYours: "people",
  organizerChanged: null,
  messageRefused: "people",
  notTried: "people",
  notSaved: null,
  notSetUp: null,
};
/** Named one by one; of more people the first ones and how many more. */
const NAMED = 5;

/**
 * Why the others weren't told, or can't be, as a sentence in the user's
 * language; the server's own for a code the app doesn't know. With
 * `withPeople` the people it is about are named also where the sentence
 * doesn't, for a change that is made and that they missed.
 */
export function useTellingReason(): (reason: TellingReason, withPeople?: boolean) => string {
  const t = useTranslations("calendar.telling");
  const locale = useLocale();
  return useCallback((reason: TellingReason, withPeople = false) => {
    const names = (people: string[]) => (people.length > NAMED
      ? `${people.slice(0, NAMED).join(", ")} (+${people.length - NAMED})`
      : new Intl.ListFormat(locale, { type: "conjunction" }).format(people));
    const needs = Object.hasOwn(KNOWN, reason.code) ? KNOWN[reason.code] : undefined;
    const own = needs !== undefined && !(needs === "people" && !reason.emails) && !(needs === "limit" && reason.limit === undefined);
    const sentence = !own
      ? serverSentence(reason.description)
      : t(exceedsLimit(reason) ? "tooManyGuests" : reason.code, { names: names(reason.emails ?? []), limit: reason.limit ?? 0 });
    return [
      sentence,
      // Only a change that wasn't made is worth making again.
      ...(own && reason.code === "uncertain" && !withPeople ? [t("uncertain_wait")] : []),
      ...(withPeople && reason.emails && own && needs !== "people" ? [t("missed", { names: names(reason.emails) })] : []),
      ...(reason.told ? [t("told", { names: names(reason.told) })] : []),
    ].filter(Boolean).join(" ");
  }, [t, locale]);
}

/** The server puts it as the middle of a sentence: no capital, no full stop. */
function serverSentence(description: string): string {
  const text = description.charAt(0).toUpperCase() + description.slice(1);
  return text === "" || /[.!?。]$/.test(text) ? text : `${text}.`;
}
