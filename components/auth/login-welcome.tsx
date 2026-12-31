import { Fragment, type ReactNode } from "react";
import { cn } from "@/lib/cn";

// A link, bold or italic. HTML in the text stays text: React escapes it.
const INLINE = /\[([^[\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)|\*\*([^\s*](?:[^\n]*?[^\s*])?)\*\*|\*([^\s*](?:[^*\n]*[^\s*])?)\*/g;

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let end = 0;
  for (const match of text.matchAll(INLINE)) {
    const [whole, label, href, bold, italic] = match;
    if (match.index > end) out.push(text.slice(end, match.index));
    end = match.index + whole.length;
    const key = match.index;
    if (bold !== undefined) {
      out.push(<strong key={key} className="font-semibold text-foreground">{inline(bold)}</strong>);
    } else if (italic !== undefined) {
      out.push(<em key={key}>{inline(italic)}</em>);
    } else if (/^(?:https?:\/\/|mailto:)/i.test(href)) {
      const web = !/^mailto:/i.test(href);
      out.push(
        <a
          key={key}
          href={href}
          {...(web ? { target: "_blank", rel: "noopener noreferrer" } : {})}
          className="text-foreground underline underline-offset-2 hover:no-underline"
        >
          {inline(label)}
        </a>,
      );
    } else {
      // Any other scheme is not linked.
      out.push(whole);
    }
  }
  if (end < text.length) out.push(text.slice(end));
  return out;
}

/** Paragraphs of lines. An env file can't always hold a line break, so a written \n is one too. */
function paragraphs(text: string): string[][] {
  return text
    .replace(/\r\n?|\\n/g, "\n")
    .split(/\n[^\S\n]*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map((paragraph) => paragraph.split("\n"));
}

export interface LoginWelcomeProps {
  title?: string;
  text?: string;
  /** In the card under the heading, or on the backdrop beside it (split layout). */
  place: "card" | "side";
}

/**
 * The operator's welcome title and text on the login page (#2068). The page
 * draws both places, and app/login.css shows the one the layout has room for.
 */
export function LoginWelcome({ title, text, place }: LoginWelcomeProps) {
  const heading = title?.trim();
  const body = paragraphs(text ?? "");
  if (!heading && body.length === 0) return null;
  const side = place === "side";
  return (
    <div className={side ? "login-welcome-side" : "login-welcome-card"} data-testid={`login-welcome-${place}`}>
      <div className={cn("break-words", side ? "login-welcome-box space-y-4" : "space-y-2 text-start")} dir="auto">
        {heading && (
          <h2 className={cn("font-semibold text-foreground", side ? "text-3xl tracking-tight" : "text-base")}>{heading}</h2>
        )}
        {body.map((lines, i) => (
          <p key={i} className={cn("text-muted-foreground", side ? "text-base" : "text-sm")}>
            {lines.map((line, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {inline(line)}
              </Fragment>
            ))}
          </p>
        ))}
      </div>
    </div>
  );
}
