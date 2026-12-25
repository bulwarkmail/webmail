"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { DateTimeField } from "@/components/ui/date-time-field";
import { invalidDateField } from "@/components/ui/date-field";
import { apiFetch, withBasePath } from "@/lib/browser-navigation";
import { formatDateTimeInZone } from "@/lib/date-format";
import { getEffectiveTimeZone, listTimeZones, toLocalDateTime } from "@/lib/timezone";
import { meetingEvent, wallTimeInstant } from "@/lib/calendar/meeting-event";
import type { MeetingPoll } from "@/lib/calendar/meeting-polls";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { useSettingsStore } from "@/stores/settings-store";
import { suggestTimes, visibleCalendarOwners } from "./find-a-time";
import type { Calendar, CalendarEvent } from "@/lib/jmap/types";

interface Props { client?: IJMAPClient | null; calendars?: Calendar[]; slot: number; onClose: () => void; schedule: (event: Partial<CalendarEvent>) => void }
const field = "block w-full min-w-0 rounded border border-border bg-background p-2 text-sm";
export function MeetingPolls({ slot, onClose, schedule, client, calendars = [] }: Props) {
  const locale = useLocale();
  const [data, setData] = useState<{owner:string; polls: MeetingPoll[]}>();
  const [creating, setCreating] = useState(false);
  const [options, setOptions] = useState(["", ""]);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const t = useTranslations("meeting_polls");
  // What both scheduling dialogs say alike.
  const tShared = useTranslations("booking_pages");
  async function findTimes(form: HTMLFormElement) {
    if (!client) return;
    const unreadDate = invalidDateField(form);
    if (unreadDate) {
      unreadDate.reportValidity();
      return;
    }
    const fields = new FormData(form);
    const zone = String(fields.get("zone"));
    const deadline = wallTimeInstant(String(fields.get("deadline")), zone);
    const minutes = Number(fields.get("minutes"));
    const emails = String(fields.get("emails")).split(/[\s,;]+/).filter(Boolean);
    if (!deadline || deadline <= Date.now() || deadline > Date.now() + 365 * 86400000 ||
        !Number.isInteger(minutes) || minutes < 5 || minutes > 1440 || !emails.length || emails.length > 50) {
      setMessage(t("error_search"));
      return;
    }
    const settings = useSettingsStore.getState();
    setBusy(true);
    setSuggestions([]);
    try {
      const result = await suggestTimes(client, {
        attendees: emails.map(email => ({email, name:email})), timeZone:zone, now:new Date(deadline + 60000),
        durationMs:minutes * 60000, visibleOwners:visibleCalendarOwners(calendars),
        workingDays:settings.calendarWorkingDays, dayStartHour:settings.calendarDayStartHour, dayEndHour:settings.calendarDayEndHour,
      });
      if (result.kind !== "ok") {
        setMessage(result.kind === "rate_limited" ? t("rate_limited") : t("availability_unavailable"));
        return;
      }
      const {slots, notChecked} = result.result;
      setSuggestions(slots.map(s => toLocalDateTime(s.start.toISOString(), zone).slice(0,16)));
      setMessage(!slots.length ? t("no_times") :
        notChecked.length ? t("not_checked", {emails: notChecked.map(a => a.email).join(", ")}) : t("check_again"));
    } catch { setMessage(t("check_failed")); }
    finally { setBusy(false); }
  }
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [confirm, setConfirm] = useState("");
  const run = useCallback(async (body: Record<string,unknown>) => {
    if (process.env.NEXT_PUBLIC_BULWARK_LITE === "1") return;
    setBusy(true);
    setMessage("");
    try {
      const response = await apiFetch("/api/meeting-polls", {
        method: "POST", headers: { "Content-Type": "application/json", "X-JMAP-Cookie-Slot": String(slot) },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        setMessage(response.status === 400 ? t("error_invalid") :
          response.status === 409 ? t("error_conflict") : t("error_unavailable"));
        return;
      }
      setData(await response.json());
      setCreating(false);
      setOptions(["",""]); setSuggestions([]);
      setConfirm("");
    } catch { setMessage(t("error_failed")); }
    finally { setBusy(false); }
  }, [slot, t]);
  useEffect(() => { void run({action:"list"}); }, [run]);
  return <Dialog isOpen onClose={onClose} title={t("title")} size="full-on-phone" dirty={creating}>
    <div className="space-y-4 text-sm">
      {creating ? <form className="space-y-3" onChange={() => {setSuggestions([]); setMessage("");}} onSubmit={e => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const zone = String(form.get("zone"));
        void run({ action:"create", title:form.get("title"), zone, minutes:Number(form.get("minutes")),
          starts:form.getAll("start").map(v => wallTimeInstant(String(v),zone)), deadline:wallTimeInstant(String(form.get("deadline")),zone),
          emails:String(form.get("emails")).split(/[\s,;]+/).filter(Boolean) });
      }}>
        <fieldset className="space-y-3" disabled={busy}>
        <label className="block">{t("meeting_title")}<input className={field} required name="title" maxLength={150} /></label>
        <label className="block">{t("guests")}<textarea className={field} name="emails" required /></label>
        <label className="block">{tShared("duration")}<input className={field} type="number" defaultValue={30} min={5} max={1440} required name="minutes" /></label>
        <label className="block">{tShared("time_zone")}<select className={field} name="zone" defaultValue={getEffectiveTimeZone()}>
          {listTimeZones().map(zone => <option key={zone}>{zone}</option>)}
        </select></label>
        <div className="block">{t("deadline")}<DateTimeField aria-label={t("deadline")} name="deadline" required onChange={() => {setSuggestions([]); setMessage("");}} /></div>
        {client?.supportsAvailability?.() && !!client.getPrincipalsAvailability && <Button type="button" variant="outline"
          onClick={e => { if (e.currentTarget.form) void findTimes(e.currentTarget.form); }}>{t("suggest")}</Button>}
        <div className="flex flex-wrap gap-2">{suggestions.map(value => <Button key={value} type="button" variant="outline"
          disabled={options.includes(value) || (options.length >= 20 && !options.includes(""))}
          onClick={() => {
            const next = [...options];
            const empty = next.indexOf("");
            next[empty < 0 ? next.length : empty] = value;
            setOptions(next);
          }}>{value.replace("T"," ")}</Button>)}</div>
        {options.map((value,i) => <div className="block" key={i}>{t("option",{number:i+1})}
          <DateTimeField aria-label={t("option",{number:i+1})} name="start" required value={value} onChange={next => setOptions(options.map((v,j) => i === j ? next : v))} />
        </div>)}
        <div className="flex flex-wrap gap-2">
          {options.length < 20 && <Button type="button" variant="outline" onClick={() => setOptions([...options,""])}>{tShared("add_time")}</Button>}
          {options.length > 2 && <Button type="button" variant="outline" onClick={() => setOptions(options.slice(0,-1))}>{tShared("remove_time")}</Button>}
        </div>
        <p>{t("create_note")}</p>
        <div className="flex gap-2">
          <Button type="button" disabled={busy} variant="outline" onClick={() => {setCreating(false); setOptions(["",""]); setSuggestions([]); setMessage("");}}>{tShared("back")}</Button>
          <Button type="submit" disabled={busy}>{t("create")}</Button>
        </div>
        </fieldset>
      </form> : <>
        <div className="flex gap-2">
          {data && <Button disabled={busy || data.polls.length >= 25} onClick={() => {setCreating(true); setMessage("");}}>{t("new")}</Button>}
          <Button variant="outline" disabled={busy} onClick={() => run({action:"list"})}>{tShared("refresh")}</Button>
        </div>
        {data && data.polls.length >= 25 && <p>{t("limit")}</p>}
        {data && <p>{t("refresh_note")}</p>}
        {data?.polls.length === 0 && <p>{t("empty")}</p>}
        {data?.polls.map(poll => {
          const open = poll.status === "open" && poll.deadline > Date.now();
          const format = (time:number) => formatDateTimeInZone(time,poll.zone,locale);
          return <details key={poll.id} className="border-t py-2 space-y-3">
            <summary className="cursor-pointer break-words font-medium">{t(open ? "poll_open" : poll.status === "open" ? "poll_expired" : `poll_${poll.status}`, {title:poll.title})}</summary>
            <p>{t("details",{minutes:poll.minutes,zone:poll.zone,deadline:format(poll.deadline),voted:poll.guests.filter(g=>g.votes.length).length,total:poll.guests.length})}</p>
            {poll.starts.map((time,i) => <div key={time} className="flex flex-wrap justify-between gap-2">
              <span>{format(time)}<br/>{t("option_counts",{available:poll.guests.filter(g=>["yes","prefer"].includes(g.votes[i])).length,preferred:poll.guests.filter(g=>g.votes[i]==="prefer").length})}</span>
              {poll.status === "closed" && time > Date.now() && <Button aria-label={t("create_event_for",{time:format(time)})} variant="outline" onClick={() => {onClose(); schedule(meetingEvent(poll,time));}}>{t("create_event")}</Button>}
            </div>)}
            {open && <p>{t("link_note")}</p>}
            {open && poll.guests.map(guest => <label key={guest.email} className="block break-words">{guest.email}
              <input className={field} readOnly onFocus={e=>e.target.select()}
                value={window.location.origin + withBasePath("/poll") + "#" + [data.owner,poll.id,guest.key].join(".")} />
            </label>)}
            <div className="flex gap-2 flex-wrap">
              {["close","cancel","delete"].filter(action => action === "close" ? poll.status === "open" :
                action === "cancel" ? poll.status !== "cancelled" : poll.status !== "open").map(action =>
                <Button key={action} disabled={busy} variant="outline" onClick={() => {
                  if (confirm === action + poll.id) void run({action,id:poll.id});
                  else setConfirm(action + poll.id);
                }}>{confirm === action + poll.id ? (action === "delete" ? tShared("confirm_delete") : t(`confirm_${action}`)) : t(action)}</Button>)}
            </div>
          </details>;
        })}
      </>}
      <p role="status">{busy ? tShared("loading") : message}</p>
    </div>
  </Dialog>;
}
