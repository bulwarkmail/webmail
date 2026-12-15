import { NextIntlClientProvider } from "next-intl";
import en from "@/locales/en/common.json";
import de from "@/locales/de/common.json";
import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import GuestPage from "@/app/(main)/book/page";
import { BookingPages } from "../booking-pages";
import type { IJMAPClient } from "@/lib/jmap/client-interface";

const start = Date.now()+86400000;
const page = {key:"page", title:"Consultation", minutes:30, buffer:5, starts:[start], zone:"UTC",
  location:"Room 4", paused:false, requests:[{id:"id",start,email:"pat@example.org",status:"pending"}]};
vi.unmock("next-intl");

it("shows the German book status when the invitation is unavailable", async () => {
  history.replaceState(null, "", "/book#org.link.private");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, {status: 404})));
  render(<NextIntlClientProvider locale="de" messages={de}><GuestPage /></NextIntlClientProvider>);
  expect(await screen.findByText(de.guest_schedule.paused)).toBeVisible();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  history.replaceState(null,"","/");
});

it("never loads organizer data from a static Lite client", () => {
  vi.stubEnv("NEXT_PUBLIC_BULWARK_LITE", "1");
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  render(<NextIntlClientProvider locale="en" messages={en}>
    <BookingPages slot={1} client={null} onClose={vi.fn()} schedule={vi.fn()} />
  </NextIntlClientProvider>);
  expect(fetcher).not.toHaveBeenCalled();
});

it("keeps the guest receipt in the private link and lets the guest withdraw",async () => {
  history.replaceState(null,"","/webmail/book#owner.page");
  const offer = {title:page.title, minutes:page.minutes, starts:[start], location:page.location};
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json(offer))
    .mockResolvedValueOnce(Response.json({id:"receipt"}))
    .mockResolvedValueOnce(Response.json({...offer,status:"pending",start}))
    .mockResolvedValueOnce(Response.json({ok:true})).mockResolvedValueOnce(Response.json(offer));
  vi.stubGlobal("fetch",fetcher);
  render(<NextIntlClientProvider locale="en" messages={en}><GuestPage /></NextIntlClientProvider>);
  fireEvent.click(await screen.findByRole("radio"));
  fireEvent.change(screen.getByLabelText("Email for your invitation"),{target:{value:"pat@example.org"}});
  fireEvent.click(screen.getByText("Request appointment"));
  expect(await screen.findByText(/Awaiting approval/)).toBeVisible();
  expect(window.location.hash).toBe("#owner.page.receipt");
  expect(fetcher.mock.calls[1][0]).toBe("/webmail/api/booking-pages");
  expect(fetcher.mock.calls[1][1].credentials).toBe("omit");
  fireEvent.click(screen.getByText("Withdraw request"));
  fireEvent.click(screen.getByText("Confirm withdrawal"));
  expect(await screen.findByText("Request withdrawn.")).toBeVisible();
  expect(window.location.hash).toBe("#owner.page");
});

it("retains a private request link when calendar policy temporarily pauses the page",async () => {
  history.replaceState(null,"","/book#owner.page.receipt");
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({error:"paused"},{status:404}));
  vi.stubGlobal("fetch",fetcher);
  render(<NextIntlClientProvider locale="en" messages={en}><GuestPage /></NextIntlClientProvider>);
  expect(await screen.findByText(/Keep this link/)).toBeVisible();
  expect(window.location.hash).toBe("#owner.page.receipt");
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("blocks approval on a known calendar conflict including the buffer",async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({owner:"org",pages:[page]}));
  vi.stubGlobal("fetch",fetcher);
  const client = {supportsAvailability:()=>true,getUsername:()=>"org@example.org",listPrincipals:async()=>({principals:[],status:"ok"}),getPrincipals:async()=>[],getAccountId:()=>"me",getPrincipalsAvailability:async()=>({
    me:{periods:[{utcStart:new Date(start-60000).toISOString(),utcEnd:new Date(start).toISOString()}]},
  })} as unknown as IJMAPClient;
  render(<NextIntlClientProvider locale="en" messages={en}><BookingPages slot={1} client={client} onClose={vi.fn()} schedule={vi.fn()}/></NextIntlClientProvider>);
  fireEvent.click(await screen.findByText(/Consultation/));
  fireEvent.click(screen.getByText("Check and approve"));
  expect(await screen.findByText(/calendar is busy/)).toBeVisible();
  expect(screen.queryByText("Confirm approval")).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("requires explicit approval and opens a separate invitation draft",async () => {
  const approved = {...page,requests:[{...page.requests[0],status:"approved"}]};
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({owner:"org",pages:[page]}))
    .mockResolvedValueOnce(Response.json({owner:"org",pages:[approved]}));
  vi.stubGlobal("fetch",fetcher);
  const schedule = vi.fn();
  render(<NextIntlClientProvider locale="en" messages={en}><BookingPages slot={2} client={null} onClose={vi.fn()} schedule={schedule}/></NextIntlClientProvider>);
  fireEvent.click(await screen.findByText(/Consultation/));
  fireEvent.click(screen.getByText("Check and approve"));
  expect(await screen.findByText(/Check your calendar manually/)).toBeVisible();
  fireEvent.click(screen.getByText("Confirm approval"));
  const button = await screen.findByText("Create invitation");
  expect(schedule).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(schedule).toHaveBeenCalledWith(expect.objectContaining({title:page.title,utcStart:new Date(start).toISOString(),
    locations:{place:expect.objectContaining({name:"Room 4"})}}));
});

it("shows the booking pages in the user's language (#2126)", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({owner:"org", pages:[page]})));
  render(<NextIntlClientProvider locale="de" messages={de}><BookingPages slot={1} client={null} onClose={vi.fn()} schedule={vi.fn()}/></NextIntlClientProvider>);
  expect(await screen.findByText("Consultation (veröffentlicht)")).toBeVisible();
  expect(screen.getByRole("dialog", {name:"Buchungsseiten"})).toBeVisible();
  expect(screen.getByText("Neue Buchungsseite")).toBeVisible();
  fireEvent.click(screen.getByText("Consultation (veröffentlicht)"));
  expect(screen.getByText("pat@example.org (wartet auf Zusage)")).toBeVisible();
  expect(screen.getByText("Prüfen und zusagen")).toBeVisible();
  expect(screen.queryByText(/Check and approve|New booking page|published/)).toBeNull();
});
