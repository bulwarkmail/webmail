"use client";

import { useEffect, useState } from "react";
import type { Choice, MeetingPoll } from "@/lib/calendar/meeting-polls";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";

type Ballot = Pick<MeetingPoll, "title" | "starts" | "deadline" | "minutes" | "zone"> & { open: boolean; votes: Choice[] };

async function submit(votes?: Choice[]): Promise<Ballot> {
  const [owner, id, key] = window.location.hash.slice(1).split(".");
  if (!owner || !id || !key) throw new Error();
  const url = window.location.pathname.replace(/\/poll\/?$/, "/api/meeting-polls");
  const response = await fetch(url, {
    method: "POST", credentials: "omit", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ owner, id, key, action: votes ? "vote" : "view", votes }),
  });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

export default function PollPage() {
  const t = useTranslations("guest_schedule");
  const locale = useLocale();
  const [poll, setPoll] = useState<Ballot>();
  const [choices, setChoices] = useState<Choice[]>([]);
  const [message, setMessage] = useState(t("loading"));
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true;
    const reload = () => window.location.reload();
    window.addEventListener("hashchange", reload);
    submit().then(data => {
      if (!active) return;
      setPoll(data);
      setChoices(data.votes);
      setMessage(data.open ? "" : t("closed"));
    }).catch(error => { if (active) setMessage(error.message === "409" ? t("closed") : t("unavailable")); });
    return () => { active = false; window.removeEventListener("hashchange", reload); };
  }, [t]);
  const format = (time: number) => new Date(time).toLocaleString(locale, { dateStyle: "full", timeStyle: "short" });
  return <main className="mx-auto max-w-xl p-5 space-y-4 overflow-y-auto h-dvh text-foreground bg-background">
    <h1 className="text-xl font-semibold break-words">{poll?.title ?? t("poll")}</h1>
    {poll && <>
      <p>{t("duration", { minutes: poll.minutes, zone: Intl.DateTimeFormat().resolvedOptions().timeZone })}</p>
      <p>{t("deadline", { date: format(poll.deadline) })}</p>
      <form className="space-y-4" onSubmit={async e => {
        e.preventDefault();
        setSaving(true);
        try {
          setPoll(await submit(choices));
          setMessage(t("saved"));
        } catch (error) {
          if (error instanceof Error && error.message === "409") {
            setPoll(undefined);
            setMessage(t("closed"));
          } else {
            setMessage(t("failed"));
          }
        } finally { setSaving(false); }
      }}>
        {poll.starts.map((start, i) => <fieldset key={start} disabled={!poll.open || saving}>
          <legend className="font-medium">{format(start)}</legend>
          <div className="flex flex-wrap gap-4">
            {(["yes", "prefer", "no"] as const).map(value => <label key={value} className="flex gap-2 py-2">
              <input type="radio" name={String(start)} required checked={choices[i] === value}
                onChange={() => { const next = [...choices]; next[i] = value; setChoices(next); setMessage(""); }} />
              {t(value)}
            </label>)}
          </div>
        </fieldset>)}
        {poll.open && <Button type="submit" disabled={saving}>{t("save")}</Button>}
      </form>
    </>}
    <p role="status">{message}</p>
  </main>;
}
