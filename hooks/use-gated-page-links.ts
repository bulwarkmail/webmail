'use client';

import { useEffect } from 'react';
import { gatePageLinks } from '@/lib/link-gate-holder';
import { onLinkChecksChange } from '@/lib/link-check-changes';
import type { ExternalLinkContext } from '@/lib/plugin-types';

/**
 * Keeps the links the page renders in `root` behind the plugins' link check
 * (gatePageLinks), after each render of `content` and when a check comes or
 * goes.
 */
export function useGatedPageLinks(root: HTMLElement | null, content: unknown, emailId?: string): void {
  useEffect(() => {
    if (!root) return;
    const extra: Partial<ExternalLinkContext> = emailId ? { emailId } : {};
    gatePageLinks(root, extra);
    return onLinkChecksChange(() => gatePageLinks(root, extra));
  }, [root, content, emailId]);
}
