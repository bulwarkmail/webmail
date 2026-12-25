"use client";

import { Fragment } from "react";
import { useTranslations } from "next-intl";
import { Clock, ExternalLink, Package, ShoppingBag, Truck } from "@/components/icons";
import { formatMomentDate, formatMoney, isWebLink, shipmentItems, summarizeItems } from "@/lib/structured-mail/format";
import type { Item, OrderStatus, Parcel, Shipment } from "@/lib/structured-mail/types";
import { cn } from "@/lib/cn";
import { useRemoteContentProxyBase } from "@/hooks/use-remote-content-proxy";
import { proxiedResourceUrl } from "@/lib/remote-content-proxy";
import { CardLink, CardShell, MetaRow, PILL_CLASS, brandText, useCardFormat } from "./card-parts";
import { CopyValueChip } from "./copy-value-chip";

const STATUS_TONE: Record<OrderStatus, string> = {
  payment_due: "bg-warning/15 text-foreground",
  processing: "bg-muted text-muted-foreground",
  problem: "bg-destructive/15 text-foreground",
  in_transit: "bg-info/15 text-foreground",
  pickup_available: "bg-success/15 text-foreground",
  returned: "bg-muted text-muted-foreground",
  delivered: "bg-success/15 text-foreground",
  cancelled: "bg-destructive/15 text-foreground",
};

/** States in which an expected arrival date is out of date. */
const ARRIVED_OR_STOPPED = new Set<OrderStatus>(["delivered", "returned", "cancelled"]);

function OrderStatusPill({ status }: { status: OrderStatus }) {
  const t = useTranslations("email_viewer.structured_mail");
  const labels: Record<OrderStatus, string> = {
    payment_due: t("order_status_payment_due"),
    processing: t("order_status_processing"),
    problem: t("order_status_problem"),
    in_transit: t("order_status_in_transit"),
    pickup_available: t("order_status_pickup_available"),
    returned: t("order_status_returned"),
    delivered: t("order_status_delivered"),
    cancelled: t("order_status_cancelled"),
  };
  return <span className={cn(PILL_CLASS, STATUS_TONE[status])}>{labels[status]}</span>;
}

/**
 * Product images, only when remote content may load for this message; https
 * only, no referrer. Through this server while the admin's gate is on, as the
 * message's own pictures (#1872).
 */
function ItemImages({ items }: { items: Item[] }) {
  const proxyBase = useRemoteContentProxyBase();
  const shown = items.flatMap((item) => {
    if (!item.image || !isWebLink(item.image) || !item.image.url.toLowerCase().startsWith("https:")) return [];
    const src = proxyBase ? proxiedResourceUrl(item.image.url, proxyBase) : item.image.url;
    return src ? [src] : [];
  });
  if (shown.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5 pt-0.5">
      {shown.map((src, i) => (
        <img
          key={`${src}-${i}`}
          src={src}
          alt=""
          referrerPolicy="no-referrer"
          loading="lazy"
          className="h-10 w-10 rounded-md border border-border bg-background object-cover"
        />
      ))}
    </div>
  );
}

/** Carrier, tracking number and expected date; no date once the order is delivered, returned or cancelled. */
function ParcelRows({ parcel, showExpected, senderDomain }: { parcel: Parcel; showExpected: boolean; senderDomain: string }) {
  const t = useTranslations("email_viewer.structured_mail");
  const { opts } = useCardFormat();
  const expectedBy = showExpected ? parcel.expectedBy : undefined;
  const carrier = brandText(parcel.carrier, senderDomain);
  if (!carrier && !parcel.trackingNumber && !expectedBy) return null;
  return (
    <>
      {(carrier || parcel.trackingNumber) && (
        <MetaRow icon={Truck}>
          <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1 min-w-0">
            {carrier && <bdi className="text-foreground/90">{carrier}</bdi>}
            {!carrier && parcel.trackingNumber && <span>{t("tracking_number")}</span>}
            {parcel.trackingNumber && <CopyValueChip
                value={parcel.trackingNumber}
                copyLabel={t("copy_tracking_number", { value: parcel.trackingNumber })}
                copiedMessage={t("copied_tracking_number")}
              />}
          </span>
        </MetaRow>
      )}
      {expectedBy && (
        <MetaRow icon={Clock}>{t("expected_by", { date: formatMomentDate(expectedBy, opts) })}</MetaRow>
      )}
    </>
  );
}

interface ShipmentCardProps {
  shipment: Shipment;
  emailId?: string;
  allowRemoteImages: boolean;
  /** The verified sender domain (cardSenderDomain). */
  senderDomain: string;
}

export function ShipmentCard({ shipment, emailId, allowRemoteImages, senderDomain }: ShipmentCardProps) {
  const t = useTranslations("email_viewer.structured_mail");
  const { opts } = useCardFormat();
  // Brand text naming a domain outside the sender's is left out (brandText).
  const carrier = brandText(shipment.parcels.find((p) => p.carrier)?.carrier, senderDomain);
  const merchant = brandText(shipment.merchant, senderDomain);
  const isParcel = !shipment.orderNumber && !shipment.merchant && shipment.parcels.length > 0;
  const kindLabel = isParcel ? t("kind_parcel") : t("kind_order");
  const title = merchant || carrier || kindLabel;
  const eyebrow = merchant && carrier ? <>{kindLabel} · <bdi>{carrier}</bdi></> : kindLabel;
  const items = shipmentItems(shipment);
  const { shown, more, count } = summarizeItems(items);
  const total = shipment.total ? formatMoney(shipment.total, opts.locale) : undefined;
  // One Track button per distinct tracking page.
  const trackLinks = shipment.parcels.map((p) => p.trackingUrl)
    .filter((l, i, all): l is NonNullable<typeof l> => isWebLink(l) && all.findIndex((o) => o?.url === l!.url) === i);
  const hasOrderLink = isWebLink(shipment.orderUrl);
  const cancelled = shipment.status === "cancelled";

  return (
    <CardShell
      kind="shipment"
      name={t("region_shipment")}
      icon={isParcel ? Truck : ShoppingBag}
      cancelled={cancelled}
      senderDomain={senderDomain}
      eyebrow={eyebrow}
      title={title}
      pills={shipment.status ? <OrderStatusPill status={shipment.status} /> : undefined}
      actions={trackLinks.length > 0 || hasOrderLink ? (
        <>
          {trackLinks.map((link, i) => (
            <CardLink key={`${link.url}-${i}`} link={link} label={t("link_track")} icon={Truck} emailId={emailId} senderDomain={senderDomain} />
          ))}
          <CardLink link={shipment.orderUrl} label={t("link_view_order")} icon={ExternalLink} emailId={emailId} senderDomain={senderDomain} />
        </>
      ) : undefined}
    >
      {shipment.orderNumber && (
        <MetaRow icon={ShoppingBag}>
          <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1 min-w-0">
            <span>{t("order_number")}</span>
            <CopyValueChip
              value={shipment.orderNumber}
              copyLabel={t("copy_order_number", { value: shipment.orderNumber })}
              copiedMessage={t("copied_order_number")}
            />
          </span>
        </MetaRow>
      )}
      {shown.length > 0 && (
        <MetaRow icon={Package}>
          <span className="text-foreground/90">
            {shown.map((item, i) => (
              <Fragment key={`${item.name}-${i}`}>
                {i > 0 && ", "}
                <bdi>{item.name}</bdi>
              </Fragment>
            ))}
          </span>
          {more > 0 && <span> {t("items_more", { count: more })}</span>}
          {allowRemoteImages && <ItemImages items={shown} />}
        </MetaRow>
      )}
      {(items.length > 0 || total) && (
        <div className="ps-5 text-sm text-muted-foreground">
          {[items.length > 0 ? t("items_count", { count }) : undefined, total ? t("total", { total }) : undefined]
            .filter(Boolean).join(" · ")}
        </div>
      )}
      {shipment.parcels.map((parcel, i) => <ParcelRows key={`${parcel.trackingNumber ?? ""}-${i}`} parcel={parcel} showExpected={!ARRIVED_OR_STOPPED.has(shipment.status ?? "processing")} senderDomain={senderDomain} />)}
    </CardShell>
  );
}
