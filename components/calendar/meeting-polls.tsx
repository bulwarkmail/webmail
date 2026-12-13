"use client";

import { useCallback, useEffect, useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { apiFetch, withBasePath } from "@/lib/browser-navigation";
import { fromWallClock, getEffectiveTimeZone, listTimeZones, parseLocalDateTime, toLocalDateTime } from "@/lib/timezone";
import type { MeetingPoll } from "@/lib/calendar/meeting-polls";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { useSettingsStore } from "@/stores/settings-store";
import { suggestTimes, visibleCalendarOwners } from "./find-a-time";
import type { Calendar, CalendarEvent, CalendarParticipant } from "@/lib/jmap/types";

export function instant(value: string, zone: string) {
  const wall = parseLocalDateTime(value);
  if (!wall) return null;
  const time = fromWallClock(wall, zone);
  return toLocalDateTime(time.toISOString(), zone).slice(0, 16) === value ? time.getTime() : null;
}

export function pollEvent(poll: Pick<MeetingPoll, "title" | "zone" | "minutes"> & { guests: {email: string}[] }, start: number): Partial<CalendarEvent> {
  const utcStart = new Date(start).toISOString();
  return {
    id: "", calendarIds: {}, title: poll.title, timeZone: poll.zone, utcStart,
    utcEnd: new Date(start + poll.minutes * 60000).toISOString(),
    start: toLocalDateTime(utcStart, poll.zone), duration: "PT" + poll.minutes + "M",
    participants: Object.fromEntries(poll.guests.map(({email}, i) => ["guest" + i, {
      "@type": "Participant", email, name: email, roles: { attendee: true }, calendarAddress: "mailto:" + email,
      kind: "individual", participationStatus: "needs-action", expectReply: true,
      description: null, sendTo: null, participationComment: null, scheduleAgent: "server",
      scheduleForceSend: false, scheduleId: null, scheduleSequence: 0, scheduleStatus: null,
      scheduleUpdated: null, invitedBy: null, delegatedTo: null, delegatedFrom: null,
      memberOf: null, locationId: null, language: null, links: null,
    } satisfies CalendarParticipant])),
  };
}

interface Props { client?: IJMAPClient | null; calendars?: Calendar[]; slot: number; onClose: () => void; schedule: (event: Partial<CalendarEvent>) => void }
const field = "block w-full min-w-0 rounded border border-border bg-background p-2 text-sm";
export function MeetingPolls({ slot, onClose, schedule, client, calendars = [] }: Props) {
  const [data, setData] = useState<{owner:string; polls: MeetingPoll[]}>();
  const [creating, setCreating] = useState(false);
  const [options, setOptions] = useState(["", ""]);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  async function findTimes(form: HTMLFormElement) {
    if (!client) return;
    const fields = new FormData(form);
    const zone = String(fields.get("zone"));
    const deadline = instant(String(fields.get("deadline")), zone);
    const minutes = Number(fields.get("minutes"));
    const emails = String(fields.get("emails")).split(/[\s,;]+/).filter(Boolean);
    if (!deadline || deadline <= Date.now() || deadline > Date.now() + 365 * 86400000 ||
        !Number.isInteger(minutes) || minutes < 5 || minutes > 1440 || !emails.length || emails.length > 50) {
      setMessage("Enter guests, duration and a future voting deadline before searching.");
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
        setMessage(result.kind === "rate_limited" ? "Availability limit reached. Try again later." : "Availability unavailable.");
        return;
      }
      const {slots, notChecked} = result.result;
      setSuggestions(slots.map(s => toLocalDateTime(s.start.toISOString(), zone).slice(0,16)));
      setMessage(!slots.length ? "No times found in the next ten working days." :
        notChecked.length ? "Availability unknown for " + notChecked.map(a => a.email).join(", ") : "Check availability again before sending invitations.");
    } catch { setMessage("Could not check availability. Enter times manually."); }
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
        setMessage(response.status === 400 ? "Choose distinct future times within a year, a deadline before the first option and up to 50 unique addresses." :
          response.status === 409 ? "Check the poll status and the limit of 25 polls. Refresh to see changes." :
          "Polls unavailable. Check your account and connection.");
        return;
      }
      setData(await response.json());
      setCreating(false);
      setOptions(["",""]); setSuggestions([]);
      setConfirm("");
    } catch { setMessage("Polls unavailable. Try again."); }
    finally { setBusy(false); }
  }, [slot]);
  useEffect(() => { void run({action:"list"}); }, [run]);
  return <Dialog isOpen onClose={onClose} title="Meeting polls" size="full-on-phone" dirty={creating}>
    <div className="space-y-4 text-sm">
      {creating ? <form className="space-y-3" onChange={() => {setSuggestions([]); setMessage("");}} onSubmit={e => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const zone = String(form.get("zone"));
        void run({ action:"create", title:form.get("title"), zone, minutes:Number(form.get("minutes")),
          starts:form.getAll("start").map(v => instant(String(v),zone)), deadline:instant(String(form.get("deadline")),zone),
          emails:String(form.get("emails")).split(/[\s,;]+/).filter(Boolean) });
      }}>
        <fieldset className="space-y-3" disabled={busy}>
        <label className="block">Meeting title<input className={field} required name="title" maxLength={150} /></label>
        <label className="block">Guest email addresses, separated by commas<textarea className={field} name="emails" required /></label>
        <label className="block">Minutes<input className={field} type="number" defaultValue={30} min={5} max={1440} required name="minutes" /></label>
        <label className="block">Time zone<select className={field} name="zone" defaultValue={getEffectiveTimeZone()}>
          {listTimeZones().map(zone => <option key={zone}>{zone}</option>)}
        </select></label>
        <label className="block">Voting deadline<input className={field} type="datetime-local" name="deadline" required /></label>
        {client?.supportsAvailability?.() && !!client.getPrincipalsAvailability && <Button type="button" variant="outline"
          onClick={e => { if (e.currentTarget.form) void findTimes(e.currentTarget.form); }}>Suggest times after deadline</Button>}
        <div className="flex flex-wrap gap-2">{suggestions.map(value => <Button key={value} type="button" variant="outline"
          disabled={options.includes(value) || (options.length >= 20 && !options.includes(""))}
          onClick={() => {
            const next = [...options];
            const empty = next.indexOf("");
            next[empty < 0 ? next.length : empty] = value;
            setOptions(next);
          }}>{value.replace("T"," ")}</Button>)}</div>
        {options.map((value,i) => <label className="block" key={i}>Option {i+1}
          <input className={field} name="start" type="datetime-local" required value={value} onChange={e => setOptions(options.map((v,j) => i === j ? e.target.value : v))} />
        </label>)}
        <div className="flex flex-wrap gap-2">
          {options.length < 20 && <Button type="button" variant="outline" onClick={() => setOptions([...options,""])}>Add time</Button>}
          {options.length > 2 && <Button type="button" variant="outline" onClick={() => setOptions(options.slice(0,-1))}>Remove last time</Button>}
        </div>
        <p>Share each guest’s voting link privately after creation. Anyone with that link can change their vote. No calendar time is reserved.</p>
        <div className="flex gap-2">
          <Button type="button" disabled={busy} variant="outline" onClick={() => {setCreating(false); setOptions(["",""]); setSuggestions([]); setMessage("");}}>Back</Button>
          <Button type="submit" disabled={busy}>Create poll</Button>
        </div>
        </fieldset>
      </form> : <>
        <div className="flex gap-2">
          {data && <Button disabled={busy || data.polls.length >= 25} onClick={() => {setCreating(true); setMessage("");}}>New poll</Button>}
          <Button variant="outline" disabled={busy} onClick={() => run({action:"list"})}>Refresh</Button>
        </div>
        {data && data.polls.length >= 25 && <p>Delete a closed or cancelled poll to create another. Your limit is 25 polls.</p>}
        {data && <p>Refresh your polls at least every 30 days to keep voting open. Changes to calendar access rules can also pause guest links until you refresh.</p>}
        {data?.polls.length === 0 && <p>No polls yet. Ask guests which times work for them.</p>}
        {data?.polls.map(poll => {
          const open = poll.status === "open" && poll.deadline > Date.now();
          const format = (time:number) => new Date(time).toLocaleString(undefined,{timeZone:poll.zone});
          return <details key={poll.id} className="border-t py-2 space-y-3">
            <summary className="cursor-pointer break-words font-medium">{poll.title} ({open ? "open" : poll.status === "open" ? "expired" : poll.status})</summary>
            <p>{poll.minutes} minutes, {poll.zone}. Deadline {format(poll.deadline)}. {poll.guests.filter(g=>g.votes.length).length} of {poll.guests.length} voted.</p>
            {poll.starts.map((time,i) => <div key={time} className="flex flex-wrap justify-between gap-2">
              <span>{format(time)}<br/>{poll.guests.filter(g=>["yes","prefer"].includes(g.votes[i])).length} available, {poll.guests.filter(g=>g.votes[i]==="prefer").length} preferred</span>
              {poll.status === "closed" && time > Date.now() && <Button aria-label={"Create event for " + format(time)} variant="outline" onClick={() => {onClose(); schedule(pollEvent(poll,time));}}>Create event</Button>}
            </div>)}
            {open && <p>Send each link only to its guest. Anyone with it can vote for them.</p>}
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
                }}>{confirm === action + poll.id ? "Confirm " + action : ({close:"Close voting",cancel:"Cancel poll",delete:"Delete poll"} as Record<string,string>)[action]}</Button>)}
            </div>
          </details>;
        })}
      </>}
      <p role="status">{busy ? "Loading…" : message}</p>
    </div>
  </Dialog>;
}
