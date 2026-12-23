import { cn } from "@/lib/cn";
import { shownFileName, splitFileName } from "@/lib/attachment-name";

/** Names up to this long are shown whole, unless they have Chinese, Japanese or Korean characters: those are twice as wide. */
const WHOLE = 24;
const WIDE = /[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7ff\uf900-\ufaff\uff00-\uffef]/;

/**
 * An attachment's name, a long one cut short before its extension: that says
 * what a click opens, so it always shows. `className` caps a long name's width.
 */
export function AttachmentNameText({ name, className }: { name: string; className?: string }) {
  const shown = shownFileName(name);
  if (shown.length <= WHOLE && !WIDE.test(shown)) return <span className="min-w-0 truncate">{shown}</span>;
  const [stem, ext] = splitFileName(shown);
  return (
    <span dir="auto" className={cn("flex min-w-0", className)}>
      <span className="truncate">{stem}</span>
      {ext && <span className="shrink-0">{ext}</span>}
    </span>
  );
}
