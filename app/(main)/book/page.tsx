"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

interface Offer {
  title: string;
  minutes: number;
  starts: number[];
  location: string;
  start?: number;
  status?: "pending" | "approved";
}

export default function BookingPage() {
  const [offer, setOffer] = useState<Offer>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const load = useCallback(async function request(action: string, fields: object = {}): Promise<void> {
    const [owner, key, id] = window.location.hash.slice(1).split(".");
    const url = window.location.pathname.replace(/\/book\/?$/, "/api/booking-pages");
    setBusy(true);
    setMessage("");
    setConfirm(false);
    try {
      if (!owner || !key) throw new Error();
      const response = await fetch(url, { method:"POST", credentials:"omit",
        headers:{"Content-Type":"application/json"}, body:JSON.stringify({owner,key,id,action,...fields}) });
      if (response.status === 410 && id && action === "view") {
        history.replaceState(null,"","#" + owner + "." + key);
        await request("view");
        setMessage("This request is no longer active. Use the original link or contact the organizer.");
        return;
      }
      if (!response.ok) {
        setMessage(response.status === 429 ? "Request limit reached. Try again later." : response.status === 409 ? "This time or request has changed. Refresh to see the latest options." :
          response.status === 400 ? "Check your email address and time." : "Page or request unavailable. Keep this link and ask the organizer to refresh their booking pages.");
        if (action === "view") setOffer(undefined);
        return;
      }
      const result = await response.json();
      if (action === "view") setOffer(result);
      else if (action === "withdraw") {
        history.replaceState(null,"","#" + owner + "." + key);
        await request("view");
        setMessage("Request withdrawn.");
      } else {
        if (action === "request") history.replaceState(null,"","#" + [owner,key,result.id].join("."));
        await request("view");
      }
    } catch { setMessage("Unable to load your request. Check the link and try again."); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => {
    void load("view");
    const reload = () => window.location.reload();
    window.addEventListener("hashchange",reload);
    return () => window.removeEventListener("hashchange",reload);
  }, [load]);
  const format = (start:number) => new Date(start).toLocaleString(undefined,{dateStyle:"full", timeStyle:"short"});
  const choices = offer?.starts.filter(start => start !== offer.start) ?? [];
  return <main className="mx-auto max-w-xl p-5 space-y-4 overflow-y-auto h-dvh text-foreground bg-background">
    <h1 className="text-xl font-semibold break-words">{offer?.title ?? "Appointment request"}</h1>
    {offer && <>
      <p className="break-words">{offer.minutes} minutes. Times in {Intl.DateTimeFormat().resolvedOptions().timeZone}. {offer.location}</p>
      {offer.start && <p role="status">{offer.status === "approved" ? "Approved by the organizer" : "Awaiting approval"}<br />{format(offer.start)}</p>}
      {offer.status && <p>Save this private page address to check your request. Anyone with the link can manage a pending request.</p>}
      {offer.status === "approved" ? <p>Wait for the calendar invitation. Reply to the invitation to change or cancel.</p> :
        <form className="space-y-4" onSubmit={e => {
          e.preventDefault();
          const fields = new FormData(e.currentTarget);
          void load(offer.status ? "move" : "request", {start:Number(fields.get("start")),email:fields.get("email")});
        }}>
          {choices.length > 0 ? <fieldset disabled={busy} className="space-y-2" key={offer.start}>
            <legend>{offer.status ? "Choose another time" : "Choose a time to request"}</legend>
            {choices.map(start => <label key={start} className="flex items-center gap-2 py-2">
              <input type="radio" name="start" value={start} required />{format(start)}
            </label>)}
            {!offer.status && <label className="block">Email for your invitation
              <input type="email" name="email" className="block w-full rounded border p-2 bg-background" required maxLength={254}/>
            </label>}
            <p>The organizer must approve your request before sending an invitation.</p>
            <Button type="submit">{offer.status ? "Change request" : "Request appointment"}</Button>
          </fieldset> : <p>No other times are available.</p>}
          {offer.status && <Button type="button" disabled={busy} variant="outline"
            onClick={() => confirm ? void load("withdraw") : setConfirm(true)}>
            {confirm ? "Confirm withdrawal" : "Withdraw request"}
          </Button>}
        </form>}
    </>}
    <p role="status">{busy ? "Loading…" : message}</p>
    <Button disabled={busy} variant="outline" onClick={() => load("view")}>Refresh</Button>
  </main>;
}
