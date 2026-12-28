"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { ClampedText } from "@/components/ui/clamped-text";

/** What an answer says and what the calendar has of it; a mail can hold one for each day of a series. */
export interface ShownAnswer {
  said: string | null;
  comment: string | null;
  text: string | null;
}

/** How many answers of one mail show before the button for the rest. */
const ANSWERS_SHOWN = 3;

/** What somebody wrote with their answer, or with a proposal for another time. */
export function GuestComment({ comment }: { comment: string }) {
  const t = useTranslations("email_viewer.calendar_invitation");
  const tEvents = useTranslations("calendar.events");
  return (
    <div className="flex gap-1" data-testid="invitation-comment">
      <span className="flex-shrink-0 italic">{t("actor_note", { comment: "" }).trim()}</span>
      <ClampedText clamp="line-clamp-3" className="italic" showMore={tEvents("show_more")} showLess={tEvents("show_less")}>{comment}</ClampedText>
    </div>
  );
}

export function GuestAnswerList({ answers }: { answers: ShownAnswer[] }) {
  const tEvents = useTranslations("calendar.events");
  const [all, setAll] = useState(false);
  const hidden = answers.length - ANSWERS_SHOWN;
  const shown = all || hidden <= 0 ? answers : answers.slice(0, ANSWERS_SHOWN);
  return (
    <div className="space-y-0.5">
      {shown.map(({ said, comment, text }, index) => (
        <div key={index} className="space-y-0.5">
          {said && <p>{said}</p>}
          {comment && comment !== answers[index - 1]?.comment && <GuestComment comment={comment} />}
          {/* Once for neighbours it is the same for, after the last of them on screen. */}
          {text && text !== shown[index + 1]?.text && <p className="leading-relaxed" data-testid="invitation-answer">{text}</p>}
        </div>
      ))}
      {hidden > 0 && (
        <button type="button" onClick={() => setAll((v) => !v)} aria-expanded={all} className="text-xs font-medium text-primary hover:underline">
          {all ? tEvents("show_less") : tEvents("more", { count: hidden })}
        </button>
      )}
    </div>
  );
}
