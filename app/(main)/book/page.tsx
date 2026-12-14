"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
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
  const t = useTranslations("guest_schedule");
  const locale = useLocale();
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
        setMessage(t("inactive"));
        return;
      }
      if (!response.ok) {
        setMessage(response.status === 429 ? t("limit") : response.status === 409 ? t("conflict") :
          response.status === 400 ? t("invalid") : t("paused"));
        if (action === "view") setOffer(undefined);
        return;
      }
      const result = await response.json();
      if (action === "view") setOffer(result);
      else if (action === "withdraw") {
        history.replaceState(null,"","#" + owner + "." + key);
        await request("view");
        setMessage(t("withdrawn"));
      } else {
        if (action === "request") history.replaceState(null,"","#" + [owner,key,result.id].join("."));
        await request("view");
      }
    } catch { setMessage(t("offline")); }
    finally { setBusy(false); }
  }, [t]);
  useEffect(() => {
    void load("view");
    const reload = () => window.location.reload();
    window.addEventListener("hashchange",reload);
    return () => window.removeEventListener("hashchange",reload);
  }, [load]);
  const format = (start:number) => new Date(start).toLocaleString(locale,{dateStyle:"full", timeStyle:"short"});
  const choices = offer?.starts.filter(start => start !== offer.start) ?? [];
  return <main className="mx-auto max-w-xl p-5 space-y-4 overflow-y-auto h-dvh text-foreground bg-background">
    <h1 className="text-xl font-semibold break-words">{offer?.title ?? t("booking")}</h1>
    {offer && <>
      <p className="break-words">{t("duration", { minutes: offer.minutes, zone: Intl.DateTimeFormat().resolvedOptions().timeZone })} {offer.location}</p>
      {offer.start && <p role="status">{offer.status === "approved" ? t("approved") : t("pending")}<br />{format(offer.start)}</p>}
      {offer.status && <p>{t("receipt")}</p>}
      {offer.status === "approved" ? <p>{t("wait")}</p> :
        <form className="space-y-4" onSubmit={e => {
          e.preventDefault();
          const fields = new FormData(e.currentTarget);
          void load(offer.status ? "move" : "request", {start:Number(fields.get("start")),email:fields.get("email")});
        }}>
          {choices.length > 0 ? <fieldset disabled={busy} className="space-y-2" key={offer.start}>
            <legend>{offer.status ? t("another") : t("choose")}</legend>
            {choices.map(start => <label key={start} className="flex items-center gap-2 py-2">
              <input type="radio" name="start" value={start} required />{format(start)}
            </label>)}
            {!offer.status && <label className="block">{t("email")}
              <input type="email" name="email" className="block w-full rounded border p-2 bg-background" required maxLength={254}/>
            </label>}
            <p>{t("approval")}</p>
            <Button type="submit">{offer.status ? t("change") : t("request")}</Button>
          </fieldset> : <p>{t("empty")}</p>}
          {offer.status && <Button type="button" disabled={busy} variant="outline"
            onClick={() => confirm ? void load("withdraw") : setConfirm(true)}>
            {confirm ? t("confirm") : t("withdraw")}
          </Button>}
        </form>}
    </>}
    <p role="status">{busy ? t("loading") : message}</p>
    <Button disabled={busy} variant="outline" onClick={() => load("view")}>{t("refresh")}</Button>
  </main>;
}
