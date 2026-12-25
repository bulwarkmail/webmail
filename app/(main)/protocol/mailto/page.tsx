import { getTranslations } from "next-intl/server";
import { railLabels } from "@/components/boot-skeleton/shell";
import { MailtoProtocolClient } from "@/components/protocol/mailto-protocol-client";

export default async function MailtoProtocolPage() {
  const t = await getTranslations("protocol_handlers");
  const tSidebar = await getTranslations("sidebar");

  return <MailtoProtocolClient openingText={t("opening_mailto")} labels={railLabels(tSidebar)} />;
}
