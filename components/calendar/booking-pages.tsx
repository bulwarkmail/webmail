"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { DateTimeField } from "@/components/ui/date-time-field";
import { apiFetch, withBasePath } from "@/lib/browser-navigation";
import type { AppointmentRequest, BookingPage } from "@/lib/calendar/booking-pages";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { CalendarEvent } from "@/lib/jmap/types";
import { formatDateTimeInZone } from "@/lib/date-format";
import { getEffectiveTimeZone, listTimeZones } from "@/lib/timezone";
import { resolveAttendees } from "./participant-availability";
import { meetingEvent, wallTimeInstant } from "@/lib/calendar/meeting-event";

const field = "block w-full min-w-0 rounded border border-border bg-background p-2 text-sm";
interface Props {
  slot: number;
  client: IJMAPClient | null;
  onClose: () => void;
  schedule: (event: Partial<CalendarEvent>) => void;
}

export function BookingPages({slot, client, onClose, schedule}: Props) {
  const locale = useLocale();
  const [data,setData] = useState<{owner:string; pages:BookingPage[]}>();
  const [creating,setCreating] = useState(false);
  const [count,setCount] = useState(1);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  const [confirm,setConfirm] = useState("");
  const t = useTranslations("booking_pages");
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
        setMessage(response.status === 400 ? t("error_times") :
          response.status === 409 ? t("error_changed") : t("error_unavailable"));
        return;
      }
      setData(await response.json());
      setCreating(false);
      setCount(1);
    } catch { setMessage(t("error_failed")); }
    finally { setBusy(false); }
  },[slot, t]);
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
      const { ownId: id } = await resolveAttendees(client, []);
      const from = new Date(row.start - page.buffer * 60000);
      const until = new Date(row.start + (page.minutes + page.buffer) * 60000);
      const answer = (await client.getPrincipalsAvailability([id],from,until))[id];
      if (!answer || !("periods" in answer)) throw new Error();
      if (answer.periods.some(p => Date.parse(p.utcStart) < until.getTime() && Date.parse(p.utcEnd) > from.getTime())) {
        setMessage(t("busy"));
        return;
      }
      setMessage(t("no_conflict"));
    } catch {
      setMessage(t("availability_unknown"));
    } finally { setBusy(false); }
    setConfirm(row.id);
  }

  return <Dialog isOpen title={t("title")} onClose={onClose} dirty={creating} size="full-on-phone">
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
          <label className="block">{t("appointment_type")}<input className={field} name="title" maxLength={160} required /></label>
          <label className="block">{t("location")}<input className={field} name="location" maxLength={160} /></label>
          <label className="block">{t("time_zone")}<select className={field} name="zone" defaultValue={getEffectiveTimeZone()}>
            {listTimeZones().map(zone => <option key={zone}>{zone}</option>)}
          </select></label>
          <div className="grid gap-3 sm:grid-cols-2">
            {([
              ["minutes","duration",5,720,30],["buffer","buffer",0,240,0],
              ["notice","notice",0,43200,60],["advance","advance",1,365,30],
            ] as const).map(([name,label,min,max,value]) => <label key={name}>{t(label)}
              <input className={field} type="number" name={name} defaultValue={value} required min={min} max={max}/>
            </label>)}
          </div>
          {Array.from({length:count},(_,i) => <div key={i} className="block">{t("start",{number:i+1})}
            <DateTimeField aria-label={t("start",{number:i+1})} name="start" required />
          </div>)}
          <div className="flex flex-wrap gap-2">
            {count < 50 && <Button type="button" variant="outline" onClick={() => setCount(count+1)}>{t("add_time")}</Button>}
            {count > 1 && <Button type="button" variant="outline" onClick={() => setCount(count-1)}>{t("remove_time")}</Button>}
          </div>
          <p>{t("publish_note")}</p>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => {setCount(1); setCreating(false);}}>{t("back")}</Button>
            <Button type="submit">{t("publish")}</Button>
          </div>
        </fieldset>
      </form> : <fieldset disabled={busy} className="space-y-3">
        <div className="flex gap-2">
          {data && data.pages.length < 10 && <Button onClick={() => setCreating(true)}>{t("new")}</Button>}
          <Button variant="outline" onClick={() => run("list")}>{t("refresh")}</Button>
        </div>
        {data && <p>{t("refresh_note")}</p>}
        {data?.pages.length === 0 && <p>{t("empty")}</p>}
        {data?.pages.length === 10 && <p>{t("limit")}</p>}
        {data?.pages.map(page => <details className="space-y-3 border-t py-2" key={page.key}>
          <summary className="cursor-pointer break-words">{t(page.paused ? "page_paused" : "page_published",{title:page.title})}</summary>
          <p>{t("page_details",{minutes:page.minutes,zone:page.zone,count:page.requests.length})}</p>
          {!page.paused && <label className="block">{t("public_link")}<input className={field} readOnly onFocus={e=>e.target.select()}
            value={window.location.origin + withBasePath("/book") + "#" + data.owner + "." + page.key} /></label>}
          <Button variant="outline" onClick={() => run(page.paused ? "resume" : "pause",{page:page.key})}>{page.paused ? t("resume") : t("pause")}</Button>
          {page.paused && page.requests.every(row => row.start <= Date.now()) && <Button variant="outline" onClick={() =>
            confirm === page.key ? run("delete",{page:page.key}) : setConfirm(page.key)}>{confirm === page.key ? t("confirm_delete") : t("delete")}</Button>}
          {page.requests.map(row => <section key={row.id} className="space-y-2 border-t pt-2">
            <h3 className="break-words">{t(row.status === "approved" ? "request_approved" : "request_pending",{email:row.email})}</h3>
            <p>{formatDateTimeInZone(row.start,page.zone,locale)}</p>
            <div className="flex gap-2 flex-wrap">
              {row.start <= Date.now() ? <span>{t("past")}</span> : row.status === "pending" ? <Button onClick={() => approve(page,row)}>{confirm === row.id ? t("confirm_approval") : t("approve")}</Button> :
                <Button onClick={() => {
                  onClose();
                  schedule({...meetingEvent({...page, guests:[row]},row.start), locations:page.location ? {
                    place:{"@type":"Location",name:page.location,description:null,locationTypes:null,coordinates:null,timeZone:null,links:null,relativeTo:null},
                  } : null});
                }}>{t("create_invitation")}</Button>}
              <Button variant="outline" onClick={() => confirm === "remove"+row.id ?
                run("remove",{page:page.key,id:row.id,start:row.start}) : setConfirm("remove"+row.id)}>
                {confirm === "remove"+row.id ? t("confirm_removal") : t("remove")}
              </Button>
            </div>
            {row.start > Date.now() && confirm === "remove"+row.id && <p>{t("remove_note")}</p>}
          </section>)}
        </details>)}
      </fieldset>}
      <p role="status">{busy ? t("loading") : message}</p>
    </div>
  </Dialog>;
}
