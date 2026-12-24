"use client";

import { useState, useRef } from "react";
import { createPortal } from "react-dom";
import { useAnchoredPosition } from "@/hooks/use-anchored-position";
import { useEscapeKey, useOutsidePress } from "@/hooks/use-dismiss";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/cn";
import { formatFileSize } from "@/lib/file-size";
import { quotaLevel, type StorageQuota } from "@/lib/quota";

/** Storage used, as a ring in the rail's footer or a meter in the status bar (`asBar`), with the numbers in a popover. */
export function StorageQuotaCircle({ quota, usagePercent, asBar = false }: { quota: StorageQuota; usagePercent: number; asBar?: boolean }) {
  const t = useTranslations("sidebar");
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const { style: popoverStyle } = useAnchoredPosition(open, buttonRef, asBar ? "above-end" : "beside");

  useOutsidePress(open, [buttonRef, popoverRef], () => setOpen(false));
  useEscapeKey(open, () => {
    setOpen(false);
    buttonRef.current?.focus();
  });

  // Usage can legitimately exceed the quota (e.g. limit lowered after the fact)
  const free = Math.max(0, quota.total - quota.used);
  const level = quotaLevel(quota);
  const strokeColor = level === "full"
    ? "stroke-destructive"
    : level === "warn"
      ? "stroke-warning"
      : "stroke-success";
  const fillColor = level === "full" ? "bg-destructive" : level === "warn" ? "bg-warning" : "bg-success";

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        onClick={() => setOpen(!open)}
        className={asBar
          ? "relative flex h-6 items-center gap-1.5 rounded px-1.5 hover:bg-muted transition-colors cursor-pointer"
          : "relative w-8 h-8 flex items-center justify-center rounded-full hover:bg-muted transition-colors cursor-pointer"}
        aria-label={t("storage")}
        aria-expanded={open}
      >
        {asBar ? (
          <>
            <span data-quota-meter="" className="h-1.5 w-20 overflow-hidden rounded-full bg-muted-foreground/25">
              <span data-quota-level={level} className={cn("block h-full", fillColor)} style={{ width: `${usagePercent}%` }} />
            </span>
            <span className="tabular-nums">{Math.round(usagePercent)}%</span>
          </>
        ) : (
          <>
            <svg className="w-8 h-8 -rotate-90" viewBox="0 0 32 32">
              <circle cx="16" cy="16" r="12" fill="none" className="stroke-muted" strokeWidth="3" />
              <circle
                cx="16" cy="16" r="12" fill="none"
                className={cn(strokeColor)}
                strokeWidth="3" strokeLinecap="round"
                strokeDasharray={`${(usagePercent / 100) * 75.4} 75.4`}
                style={{ transition: "stroke-dasharray 0.3s" }}
              />
            </svg>
            <span className="absolute text-[0.4375rem] font-bold text-muted-foreground tabular-nums">
              {Math.round(usagePercent)}%
            </span>
          </>
        )}
      </button>

      {open && createPortal(
        <div ref={popoverRef} style={popoverStyle} className="w-52 rounded-lg border border-border bg-background text-foreground shadow-lg p-3 z-50">
          <p className="text-xs font-semibold mb-2">{t("storage")}</p>
          <div className="space-y-1.5 text-xs">
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t("storage_used")}</span>
              <span className="font-medium tabular-nums">{formatFileSize(quota.used)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t("storage_free")}</span>
              <span className="font-medium tabular-nums">{formatFileSize(free)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t("storage_total")}</span>
              <span className="font-medium tabular-nums">{formatFileSize(quota.total)}</span>
            </div>
          </div>
          <div className="mt-2.5 w-full bg-muted rounded-full h-1.5">
            <div
              className={cn("h-1.5 rounded-full transition-all", fillColor)}
              style={{ width: `${usagePercent}%` }}
            />
          </div>
          <p className="text-[0.625rem] text-muted-foreground mt-1 tabular-nums">
            {Math.round(usagePercent)}% {t("storage_used").toLowerCase()}
          </p>
        </div>,
        document.body
      )}
    </div>
  );
}
