'use client';

import { useEffect, type RefObject } from 'react';
import { gatePageLinks } from '@/lib/link-gate-holder';
import { onLinkChecksChange } from '@/lib/link-check-changes';
import type { ExternalLinkContext } from '@/lib/plugin-types';

/**
 * Keeps the links the page renders in `root` behind the plugins' link check
 * (gatePageLinks), after each render of `content` and when a check comes or
 * goes.
 */
export function useGatedPageLinks(root: HTMLElement | RefObject<HTMLElement | null> | null, content: unknown, emailId?: string): void {
  useEffect(() => {
    const el = root && 'current' in root ? root.current : root;
    if (!el) return;
    const extra: Partial<ExternalLinkContext> = emailId ? { emailId } : {};
    gatePageLinks(el, extra);
    return onLinkChecksChange(() => gatePageLinks(el, extra));
  }, [root, content, emailId]);
}
