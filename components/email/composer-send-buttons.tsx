'use client';

import type { MouseEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { ChevronDown, Send, Trash2 } from '@/components/icons';

export function ComposerDiscardButton({ mvWindow, handleDiscardClick }: {
  mvWindow: boolean;
  handleDiscardClick: () => void;
}) {
  const t = useTranslations('email_composer');
  return mvWindow ? (
    <button
      type="button"
      onClick={handleDiscardClick}
      data-mv-discard=""
      className="grid h-9 w-9 place-items-center rounded-full text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      title={t('discard')}
      aria-label={t('discard')}
    >
      <Trash2 className="w-5 h-5" />
    </button>
  ) : (
    <Button
      type="button"
      variant="ghost"
      onClick={handleDiscardClick}
      data-testid="composer-discard"
      aria-label={t('discard')}
      title={t('discard')}
      className="shrink-0 px-2.5 text-muted-foreground hover:text-destructive hover:bg-destructive/10 max-md:h-11 max-md:w-11"
    >
      <Trash2 className="w-4 h-4" aria-hidden="true" />
      <span className="sr-only">{t('discard')}</span>
    </Button>
  );
}

interface SendButtonProps {
  mvWindow: boolean;
  disabled: boolean;
  tooltip?: string;
  onSend: () => void;
  arrow?: { label: string; schedules: boolean; open: boolean; onClick: (event: MouseEvent<HTMLElement>) => void };
}

export function ComposerSendButton({ mvWindow, disabled, tooltip, onSend, arrow }: SendButtonProps) {
  const t = useTranslations('email_composer');
  return arrow ? (
    <div data-mv-send={mvWindow ? "" : undefined} className="relative inline-flex shrink-0">
      <Button
        onClick={() => onSend()}
        disabled={disabled}
        title={tooltip}
        data-testid="composer-send"
        className="rounded-e-none border-e border-primary-foreground/20 max-md:h-11 max-md:px-3"
      >
        <Send className="w-4 h-4 me-2 max-md:me-1.5" />
        {t('send')}
      </Button>
      <Button
        type="button"
        onMouseDown={(e) => { if (arrow.open) e.stopPropagation(); }}
        onClick={arrow.onClick}
        disabled={disabled}
        title={arrow.label}
        aria-label={arrow.label}
        className="rounded-s-none px-2 max-md:h-11 max-md:min-w-11"
        aria-haspopup={arrow.schedules ? 'dialog' : 'menu'}
        aria-expanded={arrow.schedules ? undefined : arrow.open}
      >
        <ChevronDown className="w-4 h-4" />
      </Button>
    </div>
  ) : (
    <Button
      onClick={() => onSend()}
      disabled={disabled}
      title={tooltip}
      data-testid="composer-send"
      data-mv-send={mvWindow ? "" : undefined}
      className="shrink-0 max-md:h-11 max-md:px-4"
    >
      <Send className="w-4 h-4 me-2 max-md:me-1.5" />
      {t('send')}
    </Button>
  );
}
