'use client';

import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check, Copy } from '@/components/icons';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';

/**
 * An address, a command or a file to copy, with its button. Over plain HTTP
 * there is no clipboard: the text is selected instead, for Ctrl+C.
 */
export function CopyLine({ text, label, block }: { text: string; /** What a screen reader calls it; the text itself when it is short. */ label?: string; /** Several lines, scrolled sideways rather than wrapped. */ block?: boolean }) {
  const t = useTranslations('setup');
  const textRef = useRef<HTMLElement>(null);
  const { copied, copy: copyText } = useCopyToClipboard();
  const [failed, setFailed] = useState(false);
  const status = copied ? 'copied' : failed ? 'failed' : null;
  async function copy() {
    if (await copyText(text)) {
      setFailed(false);
      return;
    }
    const node = textRef.current;
    const selection = window.getSelection();
    if (node && selection) {
      const range = document.createRange();
      range.selectNodeContents(node);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    setFailed(true);
  }
  const Icon = status === 'copied' ? Check : Copy;
  return (
    <div>
      <div className={'flex gap-2 ' + (block ? 'items-start' : 'items-center')}>
        {block ? (
          <pre dir="ltr" tabIndex={0} className="min-w-0 flex-1 overflow-x-auto rounded-md bg-muted p-3 text-start font-mono text-xs leading-relaxed text-foreground">
            <code ref={textRef}>{text}</code>
          </pre>
        ) : (
          <code ref={textRef} dir="ltr" className="min-w-0 flex-1 break-all font-mono text-xs text-foreground">{text}</code>
        )}
        <button
          type="button"
          onClick={() => void copy()}
          aria-label={t('auth.copy_uri', { uri: label ?? text })}
          title={t('auth.copy')}
          className="-mr-2 shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <Icon className={'h-4 w-4 ' + (status === 'copied' ? 'text-success' : '')} aria-hidden="true" />
        </button>
      </div>
      <span role="status" className={status === 'failed' ? 'block text-xs text-destructive' : 'sr-only'}>
        {status === 'copied' ? t('auth.copied') : status === 'failed' ? t('auth.copy_failed') : ''}
      </span>
    </div>
  );
}
