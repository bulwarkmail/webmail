"use client";

import type { ReactNode } from "react";
import type { useTranslations } from "next-intl";
import { withBasePath } from "@/lib/browser-navigation";
import { demoInstallUrl } from "@/lib/demo/public-demo";
import { Button } from "@/components/ui/button";
import { Download, Hand, Keyboard, Mail, PenSquare, Play, Star } from "@/components/icons";

type Translate = ReturnType<typeof useTranslations>;

/**
 * The reading pane with no message open, in the demo: the welcome, what the
 * demo shows, the tour and, on the public demo, the way to an own instance.
 */
export function renderDemoWelcome({ tDemoWelcome, tWelcome, resolvedTheme, startTour }: {
  tDemoWelcome: Translate;
  tWelcome: Translate;
  resolvedTheme: string;
  startTour: () => void;
}) {
  const logoSrc = withBasePath(resolvedTheme === 'dark'
    ? '/branding/Bulwark_Logo_with_Lettering_White_and_Color.svg'
    : '/branding/Bulwark_Logo_with_Lettering_Dark_Color.svg');
  const installUrl = demoInstallUrl();
  return (
    <div className="flex-1 min-w-0 flex flex-col overflow-y-auto bg-gradient-to-br from-muted/30 to-muted/50">
      <div className="m-auto text-center p-8 max-w-md">
        <img
          src={logoSrc}
          alt="Bulwark Mail"
          className="h-12 mx-auto mb-6"
        />
        <h2 className="text-xl font-semibold text-foreground mb-3">{tDemoWelcome('title')}</h2>
        <p className="text-sm text-muted-foreground mb-6 leading-relaxed">{tDemoWelcome('description')}</p>
        <div className="flex flex-col gap-3 items-center">
          <div className="grid grid-cols-2 gap-3 text-start text-sm text-muted-foreground w-full">
            <div className="flex items-center gap-2">
              <Mail className="w-4 h-4 text-primary shrink-0" />
              <span>{tDemoWelcome('feature_email')}</span>
            </div>
            <div className="flex items-center gap-2">
              <Star className="w-4 h-4 text-primary shrink-0" />
              <span>{tDemoWelcome('feature_organize')}</span>
            </div>
            <div className="flex items-center gap-2">
              <Keyboard className="w-4 h-4 text-primary shrink-0" />
              <span>{tDemoWelcome('feature_shortcuts')}</span>
            </div>
            <div className="flex items-center gap-2">
              <Hand className="w-4 h-4 text-primary shrink-0" />
              <span>{tDemoWelcome('feature_privacy')}</span>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
            <button
              onClick={startTour}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition-colors text-sm font-medium"
            >
              <Play className="w-4 h-4" />
              {tWelcome('start_tour')}
            </button>
            {installUrl && (
              <a
                href={installUrl}
                target="_blank"
                rel="noopener"
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg border border-border bg-background text-foreground hover:bg-muted transition-colors text-sm font-medium"
              >
                <Download className="w-4 h-4" />
                {tDemoWelcome('install')}
              </a>
            )}
          </div>
          <p className="text-xs text-muted-foreground mt-2">{tDemoWelcome('hint')}</p>
        </div>
      </div>
    </div>
  );
}

/**
 * The reading pane with no message open. Rendered in Pro (embedded) too: a
 * silent void here read as "broken" in a split pane - the empty reading pane
 * should always say what it is and offer a way forward.
 */
export function renderEmptyReader({ t, emptyPaneContent, emptyPaneFooter, onCompose }: {
  t: Translate;
  /** In place of "No conversation selected" (a selection's actions). */
  emptyPaneContent?: ReactNode;
  /** Under the text (the first-run tips). */
  emptyPaneFooter?: ReactNode;
  /** Opens a new message, as the sidebar's Compose does. */
  onCompose?: () => void;
}) {
  return (
    <div data-reader-empty="" className="relative flex-1 min-w-0 flex flex-col overflow-y-auto bg-gradient-to-br from-muted/30 to-muted/50">
      {/* An empty reading pane's top is still the window's top, to drag by. */}
      <div aria-hidden="true" data-window-top-row="" className="absolute inset-x-0 top-0 h-14" />
      {emptyPaneContent ?? (
      <div className="m-auto text-center p-8">
        <div data-reader-empty-icon="" className="w-20 h-20 mx-auto mb-6 rounded-full bg-background shadow-lg flex items-center justify-center">
          <Mail className="w-10 h-10 text-muted-foreground" />
        </div>
        <h2 className="text-xl font-semibold text-foreground mb-2">{t('no_conversation_selected')}</h2>
        <p className="text-muted-foreground">{t('no_conversation_description')}</p>
        {/* A way forward: a new message, the same as the sidebar's Compose. */}
        {onCompose && (
          <Button type="button" className="mt-6 gap-2" title={t('compose_hint')} onClick={onCompose}>
            <PenSquare className="w-4 h-4" />
            {t('compose')}
          </Button>
        )}
        {emptyPaneFooter}
      </div>
      )}
    </div>
  );
}
