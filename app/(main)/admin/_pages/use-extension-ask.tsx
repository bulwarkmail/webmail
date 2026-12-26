import type { ReactNode } from 'react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useAskInPlace, type AskInPlace } from '@/components/ui/ask-in-place';
import { useConfirmDialog, type ConfirmOptions } from '@/hooks/use-confirm-dialog';

/** A question about installing, updating or rolling back an extension. */
export interface ExtensionQuestion extends ConfirmOptions {
  /** Lists permissions or hosts the admin has to read before agreeing: asked in a dialog. */
  listsGrants?: boolean;
}

export type AskExtension = (question: ExtensionQuestion) => boolean | Promise<boolean>;

/**
 * The questions of the extension pages: `askAt(at)` asks in the page at `place(at)`,
 * except what lists permissions, which gets a dialog. Render `dialogs` once.
 */
export function useExtensionAsk(): {
  askAt: (at: string) => (question: ExtensionQuestion) => Promise<boolean>;
  place: AskInPlace['place'];
  askingAt: string | null;
  dialogs: ReactNode;
} {
  const { confirm: askInPlace, place, askingAt, fallback } = useAskInPlace();
  const { dialogProps, confirm: askInDialog } = useConfirmDialog();
  return {
    askAt: (at) => ({ listsGrants, ...question }) => (listsGrants ? askInDialog(question) : askInPlace({ ...question, at })),
    place,
    askingAt,
    dialogs: (
      <>
        {fallback}
        <ConfirmDialog {...dialogProps} />
      </>
    ),
  };
}
