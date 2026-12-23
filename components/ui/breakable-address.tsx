import { Fragment, type ReactNode } from "react";
import { addressBreakPieces } from "@/lib/text-breaks";

/** BreakableAddress's content, for a place that draws often enough to spare a component. */
export function breakableAddress(text: string): ReactNode {
  return addressBreakPieces(text).map((piece, index) => (
    <Fragment key={index}>
      {index > 0 && <wbr />}
      {piece}
    </Fragment>
  ));
}

/** An address that wraps at its dots and after its @, not anywhere (lib/text-breaks.ts). */
export function BreakableAddress({ text }: { text: string }) {
  return <>{breakableAddress(text)}</>;
}
