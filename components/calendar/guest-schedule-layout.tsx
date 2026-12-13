import { NextIntlClientProvider } from "next-intl";
import { getMessages } from "next-intl/server";

// Public links have no locale prefix. Use the request locale and keep the
// client payload limited to the strings required for scheduling.
export default async function GuestScheduleLayout({ children }: { children: React.ReactNode }) {
  const { guest_schedule } = await getMessages();
  return <NextIntlClientProvider messages={{ guest_schedule }}>{children}</NextIntlClientProvider>;
}
