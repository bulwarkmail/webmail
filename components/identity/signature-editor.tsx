'use client';

import { useId, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { RichTextEditor } from '@/components/email/rich-text-editor';
import { sanitizeSignatureHtml, sanitizeSignatureHtmlForDisplay } from '@/lib/email-sanitization';
import { htmlToPlainText } from '@/lib/html-to-text';
import { textToParagraphHtml } from '@/lib/text-to-paragraph-html';
import { useSettingsStore } from '@/stores/settings-store';
import { cn } from '@/lib/utils';

const utf8Encoder = new TextEncoder();
const utf8ByteLength = (value: string) => utf8Encoder.encode(value).length;

/** The plain-text part a save sends with a formatted signature. */
export function textFromSignatureHtml(html: string): string {
  const clean = sanitizeSignatureHtml(html);
  return clean ? htmlToPlainText(clean).trim() : '';
}

/** Whether a formatted signature holds anything: text, or a picture. */
function hasSignatureContent(html: string): boolean {
  const clean = sanitizeSignatureHtml(html);
  return !!clean && (!!htmlToPlainText(clean).trim() || /<img\b/i.test(clean));
}

/**
 * The bytes the larger of the two fields takes as a save sends them: the
 * sanitized HTML and the plain text. A plain-text-only signature sends its
 * text alone. The server's limit is not known up front (Stalwart: 2047 bytes
 * up to 1.2.1, set by the admin from 1.2.2); a save it refuses tells the
 * editor the size that was too long (#2032).
 */
export function signatureBytes(html: string, text: string, plainOnly: boolean): number {
  const textBytes = utf8ByteLength(text);
  if (plainOnly) return textBytes;
  return Math.max(textBytes, utf8ByteLength(html.trim() ? sanitizeSignatureHtml(html) : ''));
}

export interface SignatureChange {
  htmlSignature?: string;
  textSignature?: string;
}

/**
 * One signature field. With formatting it has a short toolbar (bold, italic,
 * underline, lists, link, a picture by web address); the plain-text version is generated from it on every
 * change, so the two can't drift apart. "Edit as HTML" (shown with advanced
 * settings on) swaps in the HTML source. Someone who writes plain text only
 * (Composing) gets a plain text box, which leaves a stored HTML version alone.
 */
export function SignatureEditor({ html, text, plainOnly, disabled, onChange, note, refusedBytes, labelAction }: {
  html: string;
  text: string;
  plainOnly: boolean;
  disabled?: boolean;
  /** The size the server refused a save at; as long or longer is too long. */
  refusedBytes?: number | null;
  onChange: (change: SignatureChange) => void;
  /** A line under the field (the organisation's default signature). */
  note?: ReactNode;
  /** Beside the label at its end (the address's choice of signature). */
  labelAction?: ReactNode;
}) {
  const t = useTranslations('uxs_vacation');
  const showAdvanced = useSettingsStore((s) => s.showAdvancedSettings);
  const [source, setSource] = useState(false);
  const labelId = useId();
  const sizeId = useId();
  const sourceId = useId();

  const bytes = signatureBytes(html, text, plainOnly);
  const tooLong = refusedBytes != null && bytes >= refusedBytes;
  const sizeShown = tooLong;

  const editHtml = (value: string) => {
    const kept = hasSignatureContent(value) ? value : '';
    onChange({ htmlSignature: kept, textSignature: kept ? textFromSignatureHtml(kept) : '' });
  };

  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-1">
        <span id={labelId} className="block text-sm font-medium">
          {plainOnly ? t('signature_plain_label') : t('signature_label')}
        </span>
        <div className="flex min-w-0 items-center gap-3">
          {!plainOnly && (showAdvanced || source) && (
            <button
              type="button"
              className="text-xs text-primary hover:underline"
              onClick={() => setSource((on) => !on)}
              aria-pressed={source}
              disabled={disabled}
            >
              {source ? t('edit_formatted') : t('edit_as_html')}
            </button>
          )}
          {labelAction}
        </div>
      </div>

      {plainOnly ? (
        <>
          <textarea
            value={text}
            onChange={(e) => onChange({ textSignature: e.target.value })}
            rows={4}
            disabled={disabled}
            aria-labelledby={labelId}
            aria-describedby={sizeShown ? sizeId : undefined}
            aria-invalid={tooLong}
            className={cn(
              'flex w-full rounded-md border bg-background px-3 py-2 text-sm text-foreground transition-all duration-200 hover:border-muted-foreground focus-visible:outline-hidden focus-visible:border-ring disabled:cursor-not-allowed disabled:opacity-50',
              tooLong ? 'border-destructive' : 'border-input',
            )}
          />
          <p className="text-xs text-muted-foreground mt-1">{t('signature_plain_description')}</p>
        </>
      ) : source ? (
        <>
          <textarea
            id={sourceId}
            value={html}
            onChange={(e) => editHtml(e.target.value)}
            rows={6}
            disabled={disabled}
            aria-label={t('html_source_label')}
            aria-describedby={sizeShown ? sizeId : undefined}
            aria-invalid={tooLong}
            className={cn(
              'flex w-full rounded-md border bg-background px-3 py-2 text-sm text-foreground font-mono transition-all duration-200 hover:border-muted-foreground focus-visible:outline-hidden focus-visible:border-ring disabled:cursor-not-allowed disabled:opacity-50',
              tooLong ? 'border-destructive' : 'border-input',
            )}
          />
          {html.trim() && (
            <div
              className="mt-2 p-2 border rounded bg-muted text-sm break-words min-w-0"
              data-testid="signature-source-preview"
              dangerouslySetInnerHTML={{ __html: sanitizeSignatureHtmlForDisplay(html) }}
            />
          )}
        </>
      ) : (
        <div className={cn('rounded-md border overflow-hidden', tooLong ? 'border-destructive' : 'border-input')}>
          <RichTextEditor
            content={html || textToParagraphHtml(text)}
            onChange={editHtml}
            // A few lines and a logo: the out-of-office toolbar plus a picture by web address.
            toolbar="short"
            pictureFromWeb
            ariaLabel={t('signature_label')}
            ariaInvalid={tooLong}
            ariaDescribedBy={sizeShown ? sizeId : undefined}
          />
        </div>
      )}

      {sizeShown && (
        <p
          id={sizeId}
          data-testid="signature-size"
          role="status"
          aria-live="polite"
          className="text-xs mt-1 tabular-nums text-destructive"
        >
          {t('signature_refused', { bytes })}
        </p>
      )}
      {note}
    </div>
  );
}
