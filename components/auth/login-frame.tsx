import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

export interface LoginFrameProps {
  /** The card's contents. */
  children: ReactNode;
  /** Above the card: the theme menu in the corner, dialogs. */
  before?: ReactNode;
  /** Under the card: company name and links. */
  footer?: ReactNode;
  /** The footer holds only what a narrow window needs, so a wide one leaves it out. */
  footerNarrowOnly?: boolean;
  /** On the backdrop beside the form, where the split layout leaves room for it. */
  side?: ReactNode;
  /** The demo card is a little wider. */
  size?: "default" | "wide";
  cardClassName?: string;
}

/**
 * The login page's frame: the backdrop, the card and the footer under it.
 * Layout and background follow the admin's settings through app/login.css,
 * so the page and its loading skeleton (components/boot-skeleton/
 * login-skeleton.tsx) share this and come out the same on the first paint.
 */
export function LoginFrame({ children, before, footer, footerNarrowOnly, side, size = "default", cardClassName }: LoginFrameProps) {
  return (
    <div className="login-frame">
      <div aria-hidden="true" className="login-backdrop" />
      {before}
      <div className="login-stage">
        <div className="login-panel" data-size={size === "wide" ? "wide" : undefined}>
          <div className={cn("login-card", cardClassName)}>{children}</div>
          {footer ? <div className="login-footer" data-narrow-only={footerNarrowOnly ? "" : undefined}>{footer}</div> : null}
        </div>
        {side}
      </div>
    </div>
  );
}
