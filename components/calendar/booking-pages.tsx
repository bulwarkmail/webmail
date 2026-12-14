"use client";

import { useCallback, useEffect, useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { apiFetch, withBasePath } from "@/lib/browser-navigation";
import type { AppointmentRequest, BookingPage } from "@/lib/calendar/booking-pages";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { CalendarEvent } from "@/lib/jmap/types";
import { getEffectiveTimeZone, listTimeZones } from "@/lib/timezone";
import { loadAttendeeDirectory } from "./participant-availability";
import { meetingEvent, wallTimeInstant } from "@/lib/calendar/meeting-event";

const field = "block w-full min-w-0 rounded border border-border bg-background p-2 text-sm";
interface Props {
  slot: number;
  client: IJMAPClient | null;
  onClose: () => void;
  schedule: (event: Partial<CalendarEvent>) => void;
}

export function BookingPages({slot, client, onClose, schedule}: Props) {
  const [data,setData] = useState<{owner:string; pages:BookingPage[]}>();
  const [creating,setCreating] = useState(false);
  const [count,setCount] = useState(1);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  const [confirm,setConfirm] = useState("");
  const run = useCallback(async (action:string, fields:object = {}) => {
    if (process.env.NEXT_PUBLIC_BULWARK_LITE === "1") return;
    setBusy(true);
    setMessage("");
    setConfirm("");
    try {
      const response = await apiFetch("/api/booking-pages", {
        method:"POST", headers:{"Content-Type":"application/json","X-JMAP-Cookie-Slot":String(slot)},
        body: JSON.stringify({action,...fields}),
      });
      if (!response.ok) {
        setMessage(response.status === 400 ? "Check your times. Each must be unique, after the notice period and within one year." :
          response.status === 409 ? "This request or page has changed. Refresh before continuing." :
          "Booking pages unavailable. Check your account and connection.");
        return;
      }
      setData(await response.json());
      setCreating(false);
      setCount(1);
    } catch { setMessage("Could not save or load booking pages. Try again."); }
    finally { setBusy(false); }
  },[slot]);
  useEffect(() => { void run("list"); },[run]);

  async function approve(page: BookingPage, row: AppointmentRequest) {
    if (confirm === row.id) {
      await run("approve",{page:page.key,id:row.id,start:row.start});
      return;
    }
    setBusy(true);
    setConfirm("");
    setMessage("");
    try {
      if (!client?.supportsAvailability?.() || !client.getPrincipalsAvailability) throw new Error();
      const directory = await loadAttendeeDirectory(client);
      const email = client.getUsername()?.trim().toLowerCase() ?? "";
      const id = directory.byEmail.get(email)?.id ?? client.getAccountId();
      const from = new Date(row.start - page.buffer * 60000);
      const until = new Date(row.start + (page.minutes + page.buffer) * 60000);
      const answer = (await client.getPrincipalsAvailability([id],from,until))[id];
      if (!answer || !("periods" in answer)) throw new Error();
      if (answer.periods.some(p => Date.parse(p.utcStart) < until.getTime() && Date.parse(p.utcEnd) > from.getTime())) {
        setMessage("Your calendar is busy at this time. Resolve the conflict before approving.");
        return;
      }
      setMessage("No conflict reported. Approving updates the guest page. Create the invitation separately.");
    } catch {
      setMessage("Availability unavailable. Check your calendar manually before confirming approval.");
    } finally { setBusy(false); }
    setConfirm(row.id);
  }

  return <Dialog isOpen title="Booking pages" onClose={onClose} dirty={creating} size="full-on-phone">
    <div className="space-y-4 text-sm">
      {creating ? <form onSubmit={e => {
        e.preventDefault();
        const fields = new FormData(e.currentTarget);
        const zone = String(fields.get("zone"));
        void run("publish",{
          title:fields.get("title"),location:fields.get("location"),zone,
          starts:fields.getAll("start").map(v => wallTimeInstant(String(v),zone)),
          minutes:Number(fields.get("minutes")),buffer:Number(fields.get("buffer")),
          advance:Number(fields.get("advance")),notice:Number(fields.get("notice")),
        });
      }}>
        <fieldset disabled={busy} className="space-y-3">
          <label className="block">Appointment type<input className={field} name="title" maxLength={160} required /></label>
          <label className="block">Public location<input className={field} name="location" maxLength={160} /></label>
          <label className="block">Time zone<select className={field} name="zone" defaultValue={getEffectiveTimeZone()}>
            {listTimeZones().map(zone => <option key={zone}>{zone}</option>)}
          </select></label>
          <div className="grid gap-3 sm:grid-cols-2">
            {([
              ["minutes","Duration in minutes",5,720,30],["buffer","Buffer in minutes per side (both appointments add their buffers)",0,240,0],
              ["notice","Minimum notice in minutes",0,43200,60],["advance","Days ahead to offer",1,365,30],
            ] as const).map(([name,label,min,max,value]) => <label key={name}>{label}
              <input className={field} type="number" name={name} defaultValue={value} required min={min} max={max}/>
            </label>)}
          </div>
          {Array.from({length:count},(_,i) => <label key={i} className="block">Start {i+1}
            <input className={field} type="datetime-local" name="start" required />
          </label>)}
          <div className="flex flex-wrap gap-2">
            {count < 50 && <Button type="button" variant="outline" onClick={() => setCount(count+1)}>Add time</Button>}
            {count > 1 && <Button type="button" variant="outline" onClick={() => setCount(count-1)}>Remove last time</Button>}
          </div>
          <p>Anyone with the link can see the appointment type, location and offered times and submit an unverified email address. Requests require your approval. Publishing does not check or reserve your calendar.</p>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => {setCount(1); setCreating(false);}}>Back</Button>
            <Button type="submit">Publish page</Button>
          </div>
        </fieldset>
      </form> : <fieldset disabled={busy} className="space-y-3">
        <div className="flex gap-2">
          {data && data.pages.length < 10 && <Button onClick={() => setCreating(true)}>New booking page</Button>}
          <Button variant="outline" onClick={() => run("list")}>Refresh</Button>
        </div>
        {data && <p>Refresh your pages at least every 30 days to keep accepting requests. Changes to calendar access rules can also pause guest links until you refresh.</p>}
        {data?.pages.length === 0 && <p>No pages yet. Publish specific times for guests to request.</p>}
        {data?.pages.length === 10 && <p>Delete a paused page to create another. Your limit is ten pages.</p>}
        {data?.pages.map(page => <details className="space-y-3 border-t py-2" key={page.key}>
          <summary className="cursor-pointer break-words">{page.title} ({page.paused ? "paused" : "published"})</summary>
          <p>{page.minutes} minutes, {page.zone}. {page.requests.length} requests.</p>
          {!page.paused && <label className="block">Public link<input className={field} readOnly onFocus={e=>e.target.select()}
            value={window.location.origin + withBasePath("/book") + "#" + data.owner + "." + page.key} /></label>}
          <Button variant="outline" onClick={() => run(page.paused ? "resume" : "pause",{page:page.key})}>{page.paused ? "Resume" : "Pause requests"}</Button>
          {page.paused && page.requests.every(row => row.start <= Date.now()) && <Button variant="outline" onClick={() =>
            confirm === page.key ? run("delete",{page:page.key}) : setConfirm(page.key)}>{confirm === page.key ? "Confirm deletion" : "Delete page"}</Button>}
          {page.requests.map(row => <section key={row.id} className="space-y-2 border-t pt-2">
            <h3 className="break-words">{row.email} ({row.status})</h3>
            <p>{new Date(row.start).toLocaleString(undefined,{timeZone:page.zone})}</p>
            <div className="flex gap-2 flex-wrap">
              {row.start <= Date.now() ? <span>Past appointment</span> : row.status === "pending" ? <Button onClick={() => approve(page,row)}>{confirm === row.id ? "Confirm approval" : "Check and approve"}</Button> :
                <Button onClick={() => {
                  onClose();
                  schedule({...meetingEvent({...page, guests:[row]},row.start), locations:page.location ? {
                    place:{"@type":"Location",name:page.location,description:null,locationTypes:null,coordinates:null,timeZone:null,links:null,relativeTo:null},
                  } : null});
                }}>Create invitation</Button>}
              <Button variant="outline" onClick={() => confirm === "remove"+row.id ?
                run("remove",{page:page.key,id:row.id,start:row.start}) : setConfirm("remove"+row.id)}>
                {confirm === "remove"+row.id ? "Confirm removal" : "Remove request"}
              </Button>
            </div>
            {row.start > Date.now() && confirm === "remove"+row.id && <p>The time may become available again. Notify the guest and cancel any calendar invitation separately.</p>}
          </section>)}
        </details>)}
      </fieldset>}
      <p role="status">{busy ? "Loading…" : message}</p>
    </div>
  </Dialog>;
}
