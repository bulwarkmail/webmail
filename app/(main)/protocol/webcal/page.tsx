import { getTranslations } from "next-intl/server";
import { WebcalProtocolClient } from "@/components/protocol/webcal-protocol-client";
import { railLabels } from "@/components/boot-skeleton/shell";
import { calendarSkeletonText } from "@/components/boot-skeleton/calendar-skeleton";

export default async function WebcalProtocolPage() {
  const t = await getTranslations("protocol_handlers");
  const tSidebar = await getTranslations("sidebar");
  const tCalendar = await getTranslations("calendar");

  return (
    <WebcalProtocolClient
      openingText={t("opening_webcal")}
      labels={railLabels(tSidebar)}
      text={calendarSkeletonText(tCalendar)}
    />
  );
}
