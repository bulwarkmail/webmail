"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Avatar } from "@/components/ui/avatar";
import { Loader2, Maximize2, Send } from "@/components/icons";
import { toUnicodeEmail } from "@/lib/idn";
import { cn } from "@/lib/cn";
import type { useQuickReply } from "@/hooks/use-quick-reply";
import { QuickReplyPluginActions } from "./quick-reply-plugin-actions";

interface QuickReplyBoxProps {
  quickReply: ReturnType<typeof useQuickReply>;
  /** The signed-in account, for the avatar beside the box. */
  account: { name: string; email: string; color?: string };
  /** "Open full editor": the reply composer with what was typed so far. */
  onOpenFullEditor: (text: string) => void;
  /** What sits right above the box (a team mailbox's note line). */
  above: ReactNode;
  /**
   * The message's body is still on its way: the reply row keeps its place
   * but is not drawn and cannot be reached, and offers plugins no composer.
   */
  held?: boolean;
}

/** The quick reply box docked under the open message. */
export function QuickReplyBox({ quickReply, account, onOpenFullEditor, above, held = false }: QuickReplyBoxProps) {
  const t = useTranslations('email_viewer');
  const tComposer = useTranslations('email_composer');
  const tWords = useTranslations('compose_words');
  const tCommon = useTranslations('common');
  return (
    <div ref={quickReply.boxRef} data-quick-reply-box="" data-reply-started={quickReply.started ? "" : undefined} data-toast-avoid="bottom" className="bg-background border-t border-border px-6 mt-auto max-sm:scroll-mb-16" style={{ paddingBlock: 'var(--density-header-py)' }}>
      {/* Team mailboxes: the note line right above the reply box. */}
      {above}
      <div className={cn("flex items-start", held && "invisible")} inert={held} aria-hidden={held || undefined} style={{ gap: 'var(--density-item-gap)' }}>
        <div className="flex-shrink-0">
          <Avatar
            name={account.name}
            email={account.email}
            size="lg"
            className="shadow-sm w-10 h-10"
            disableFavicon
            fallbackColor={account.color}
          />
        </div>
        <div className="flex-1 min-w-0 space-y-3">
            <textarea
              ref={quickReply.inputRef}
              value={quickReply.text}
              onChange={(e) => quickReply.setText(e.target.value)}
              onFocus={() => quickReply.setFocused(true)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void quickReply.send();
                }
              }}
              placeholder={quickReply.placeholder}
              className={cn(
                "w-full px-3 py-2 text-sm border border-border bg-background text-foreground rounded-lg",
                "hover:border-accent focus:border-primary focus:outline-hidden transition-all",
                "resize-none"
              )}
              rows={quickReply.focused || quickReply.text ? 3 : 2}
              disabled={quickReply.sending}
            />

            {/* Action buttons - show when focused or has text */}
            {!held && (quickReply.focused || quickReply.text) && (
              <div className="flex flex-wrap items-center justify-end gap-2 animate-in fade-in slide-in-from-top-1 duration-200">
                {quickReply.from?.email && (
                  <span data-testid="quick-reply-from" dir="auto" className="me-auto min-w-0 truncate text-xs text-muted-foreground">
                    {tComposer('from')}: <span dir="ltr">{quickReply.from.name ? `${quickReply.from.name} <${toUnicodeEmail(quickReply.from.email)}>` : toUnicodeEmail(quickReply.from.email)}</span>
                  </span>
                )}
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      quickReply.setText("");
                      quickReply.setFocused(false);
                    }}
                    disabled={quickReply.sending}
                  >
                    {tCommon('cancel')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      onOpenFullEditor(quickReply.text);
                      quickReply.setText("");
                      quickReply.setFocused(false);
                    }}
                    disabled={quickReply.sending}
                    className="text-muted-foreground"
                    data-testid="quick-reply-full-editor"
                  >
                    <Maximize2 className="w-4 h-4 me-1" />
                    {tWords('open_full_editor')}
                  </Button>
                  <QuickReplyPluginActions
                    key={quickReply.key}
                    composerId={quickReply.composerId}
                    inputRef={quickReply.inputRef}
                    readMetadata={quickReply.metadata}
                    onChange={quickReply.setText}
                  />
                  <Button
                    size="sm"
                    onClick={quickReply.send}
                    disabled={!quickReply.text.trim() || quickReply.sending}
                  >
                    {quickReply.sending ? (
                      <>
                        <Loader2 className="w-4 h-4 me-1 animate-spin" />
                        {t('sending')}
                      </>
                    ) : (
                      <>
                        <Send className="w-4 h-4 me-1" />
                        {t('send')}
                      </>
                    )}
                  </Button>
                </div>
              </div>
            )}
        </div>
      </div>
    </div>
  );
}
