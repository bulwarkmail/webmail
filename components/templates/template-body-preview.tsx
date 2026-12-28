'use client';

import { cn } from '@/lib/cn';
import { CONTAINED_HTML_SCROLL_CLASS } from '@/lib/contained-html';
import { sanitizeEmailHtmlForPreview } from '@/lib/email-sanitization';
import type { EmailTemplate } from '@/lib/template-types';

/** A template's body as it goes into the composer, for templates the user can't open in the editor. */
export function TemplateBodyPreview({ template }: { template: Pick<EmailTemplate, 'body' | 'isHTML'> }) {
  if (template.isHTML) {
    return (
      <div
        className={cn(CONTAINED_HTML_SCROLL_CLASS, "max-h-60 text-sm break-words text-foreground")}
        dangerouslySetInnerHTML={{ __html: sanitizeEmailHtmlForPreview(template.body || '') }}
      />
    );
  }
  return <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words font-sans text-sm text-foreground">{template.body}</pre>;
}
