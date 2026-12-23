"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { BreakableAddress } from "@/components/ui/breakable-address";

/**
 * A conversation message's sender: the name, then the address in angle
 * brackets. Anyone can write any name, so the address always gets its room
 * and the name is what ends in "…". Where not even a few letters of the name
 * fit beside it, the address goes under the name, and one longer than the
 * line wraps at its dots: it is never cut. The whole pair is the tooltip. A
 * badge (the verified-brand check) sits right after the name and stays when
 * the name is cut.
 */
export function SenderNameLine({ name, address, nameNode, addressNode, badge, className }: {
  name: string;
  /** Shown only when the sender has a name as well. */
  address?: string | null;
  /** The name as a control of its own (the open message's contact button). */
  nameNode?: ReactNode;
  /** The address as a control of its own. */
  addressNode?: ReactNode;
  /** Right after the name, before the address. */
  badge?: ReactNode;
  className?: string;
}) {
  const showAddress = !!address && !!name && address !== name;
  return (
    <span
      className={cn("flex flex-wrap items-baseline gap-x-2 flex-[1_1_9rem] min-w-[min(100%,9rem)] max-w-max", className)}
      title={showAddress ? `${name} <${address}>` : undefined}
      data-sender-line=""
    >
      {/* Asks for a few letters' room only, so the address stays on the line
          as long as they fit, then takes what the address leaves. */}
      <span
        className={cn("flex items-center gap-1 leading-5", showAddress ? "flex-[1_1_0] max-w-max" : "min-w-0 max-w-full")}
        style={showAddress ? { minWidth: `min(100%, ${Math.min(name.length * 0.6, 6)}em)` } : undefined}
        data-sender-name=""
      >
        <span dir="auto" className="min-w-0 truncate leading-5">{nameNode ?? name}</span>
        {badge}
      </span>
      {showAddress && (
        <span className="min-w-0 max-w-full text-xs font-normal text-muted-foreground break-words leading-5" data-sender-address="">
          &lt;{addressNode ?? <BreakableAddress text={address} />}&gt;
        </span>
      )}
    </span>
  );
}
