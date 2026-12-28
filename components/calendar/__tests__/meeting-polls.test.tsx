import { NextIntlClientProvider } from "next-intl";
import en from "@/locales/en/common.json";
import de from "@/locales/de/common.json";
import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import PollPage from "@/app/(main)/poll/page";
import { MeetingPolls } from "../meeting-polls";
import { meetingEvent } from "@/lib/calendar/meeting-event";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { MeetingPoll } from "@/lib/calendar/meeting-polls";

const poll: MeetingPoll = {
  title:"Budget discussion", zone:"Europe/Berlin", minutes:45,
  starts:[Date.parse("2035-03-25T00:45:00Z"), Date.parse("2035-03-25T14:00:00Z")],
  deadline:Date.parse("2035-03-22T00:00:00Z"), id:"123", status:"open",
  guests:[{email:"pat@example.org", key:"private", votes:["yes","prefer"]}],
};

vi.unmock("next-intl");

it("shows the German poll status when the invitation is unavailable", async () => {
  history.replaceState(null, "", "/poll#org.link.private");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, {status: 409})));
  render(<NextIntlClientProvider locale="de" messages={de}><PollPage /></NextIntlClientProvider>);
  expect(await screen.findByText(de.guest_schedule.closed)).toBeVisible();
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
    <MeetingPolls slot={1} client={null} onClose={vi.fn()} schedule={vi.fn()} />
  </NextIntlClientProvider>);
  expect(fetcher).not.toHaveBeenCalled();
});

it("submits a complete ballot using the private fragment from a mounted voting page", async () => {
  history.replaceState(null,"","/webmail/poll#org.123.private");
  const ballot = {title:poll.title, starts:poll.starts, deadline:poll.deadline, minutes:45, open:true, votes:[]};
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json(ballot)).mockResolvedValueOnce(Response.json(ballot));
  vi.stubGlobal("fetch",fetcher);
  render(<NextIntlClientProvider locale="en" messages={en}><PollPage /></NextIntlClientProvider>);
  expect(await screen.findByText(poll.title)).toBeVisible();
  fireEvent.click(screen.getAllByLabelText("Preferred")[0]);
  fireEvent.click(screen.getAllByLabelText("Available")[1]);
  fireEvent.click(screen.getByText("Save vote"));
  expect(await screen.findByText(/Vote saved/)).toBeVisible();
  expect(fetcher.mock.calls[1][0]).toBe("/webmail/api/meeting-polls");
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({owner:"org",id:"123",key:"private",action:"vote",votes:["prefer","yes"]});
  expect(fetcher.mock.calls[1][1].credentials).toBe("omit");
});

it("removes the ballot when voting closes before submission", async () => {
  history.replaceState(null, "", "/poll#org.123.private");
  const ballot = { ...poll, open: true, votes: ["yes", "prefer"] };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json(ballot))
    .mockResolvedValueOnce(new Response(null, {status: 409})));
  render(<NextIntlClientProvider locale="en" messages={en}><PollPage /></NextIntlClientProvider>);
  fireEvent.click(await screen.findByText("Save vote"));
  expect(await screen.findByText(en.guest_schedule.closed)).toBeVisible();
  expect(screen.queryByRole("radio")).toBeNull();
  expect(screen.queryByText("Save vote")).toBeNull();
});

it("uses working-hour suggestions after the deadline and discloses unchecked guests", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({owner:"org", polls:[]}));
  vi.stubGlobal("fetch", fetcher);
  const client = {
    getUsername: () => "me@example.org", getAccountId: () => "me",
    supportsAvailability: () => true, mayGetAvailability: async () => true,
    listPrincipals: async () => ({ principals: [], status:"ok" }), getPrincipals: async () => [],
    getPrincipalsAvailability: async () => ({me:{periods:[]}}),
  } as unknown as IJMAPClient;
  render(<NextIntlClientProvider locale="en" messages={en}><MeetingPolls slot={1} client={client} onClose={vi.fn()} schedule={vi.fn()} /></NextIntlClientProvider>);
  fireEvent.click(await screen.findByText("New poll"));
  const deadline = new Date(Date.now() + 86400000 * 3).toISOString().slice(0,10) + "T12:00";
  fireEvent.change(screen.getByLabelText("Time zone"),{target:{value:"UTC"}});
  const deadlineField = within(screen.getByRole("group",{name:"Voting deadline"}));
  fireEvent.change(deadlineField.getByLabelText("Voting deadline: date"),{target:{value:deadline.slice(0,10)}});
  fireEvent.change(deadlineField.getByLabelText("Voting deadline: time"),{target:{value:"12:00"}});
  fireEvent.change(screen.getByLabelText(/Guest email/),{target:{value:"pat@example.org"}});
  fireEvent.click(screen.getByText("Suggest times after deadline"));
  expect(await screen.findByText(/Availability unknown for pat/)).toBeVisible();
  fireEvent.click(screen.getAllByRole("button",{name:/^\d{4}-/})[0]);
  const start = String(new FormData(screen.getByRole("group",{name:"Option 1"}).closest("form")!).getAll("start")[0]);
  expect(Date.parse(start+"Z")).toBeGreaterThan(Date.parse(deadline+"Z"));
});

it("opens a closed poll as an event with the chosen time and attendees", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({owner:"org",polls:[{...poll,status:"closed"}]}));
  vi.stubGlobal("fetch", fetcher);
  const schedule = vi.fn();
  render(<NextIntlClientProvider locale="en" messages={en}><MeetingPolls slot={2} onClose={vi.fn()} schedule={schedule} /></NextIntlClientProvider>);
  fireEvent.click(await screen.findByText(/Budget discussion/));
  expect(fetcher.mock.calls[0][1].headers["X-JMAP-Cookie-Slot"]).toBe("2");
  fireEvent.click(screen.getAllByText("Create event")[0]);
  expect(schedule).toHaveBeenCalledWith(meetingEvent(poll,poll.starts[0]));
  const draft = schedule.mock.calls[0][0];
  expect(draft).toMatchObject({start:"2035-03-25T01:45:00",duration:"PT45M",utcEnd:"2035-03-25T01:30:00.000Z",
    participants:{guest0:{calendarAddress:"mailto:pat@example.org"}}});
  expect(JSON.stringify(draft)).not.toContain("private");
});

it("shows the poll list in the user's language (#2126)", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({owner:"org", polls:[{...poll, status:"closed"}]})));
  render(<NextIntlClientProvider locale="de" messages={de}><MeetingPolls slot={1} onClose={vi.fn()} schedule={vi.fn()} /></NextIntlClientProvider>);
  expect(await screen.findByText("Budget discussion (geschlossen)")).toBeVisible();
  expect(screen.getByText("Neue Umfrage")).toBeVisible();
  expect(screen.getByRole("dialog", {name:"Terminumfragen"})).toBeVisible();
  fireEvent.click(screen.getByText("Budget discussion (geschlossen)"));
  expect(screen.getByText(/Abgestimmt: 1 von 1/)).toBeVisible();
  expect(screen.getByText(/^25\.03\.2035, (16:00|04:00 PM)/)).toBeVisible();
  expect(screen.getByText("Umfrage löschen")).toBeVisible();
  expect(screen.queryByText(/voted|Delete poll|New poll/)).toBeNull();
});
