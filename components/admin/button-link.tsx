'use client';

import type { AnchorHTMLAttributes } from 'react';
import { cn } from '@/lib/cn';
import { AdminLink } from './admin-link';

interface AdminButtonLinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  href: string;
  /** A link out of the panel (a hard navigation) rather than to another admin page. */
  external?: boolean;
}

/** A link that looks like a small Button, for actions that open a page. */
export function AdminButtonLink({ href, external, className, children, ...rest }: AdminButtonLinkProps) {
  const classes = cn(
    'inline-flex h-9 items-center justify-center gap-2 rounded-md px-3 text-sm font-medium transition-all duration-200',
    'focus-visible:outline-hidden',
    'border border-input bg-background hover:bg-accent hover:text-accent-foreground',
    className,
  );
  if (external) {
    return <a href={href} className={classes} {...rest}>{children}</a>;
  }
  return <AdminLink href={href} className={classes} {...rest}>{children}</AdminLink>;
}
