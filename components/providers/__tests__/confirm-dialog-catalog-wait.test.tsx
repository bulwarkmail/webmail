import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('next-intl');
vi.mock('next/navigation', () => ({
  usePathname: () => '/en/mail/folder/trash',
}));

import { useTranslations } from 'next-intl';
import { loadFirstScreenCatalog } from '@/i18n/catalog';
import { isFullCatalogReady, waitForFullCatalog } from '@/i18n/catalog-ready';
import { useConfirmDialog } from '@/hooks/use-confirm-dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { IntlProvider, LOCALE_LOADERS } from '../intl-provider';
import { useAskInPlace, type AskInPlaceOptions } from '@/components/ui/ask-in-place';
import { useLocaleStore } from '@/stores/locale-store';
import { useToastStore } from '@/stores/toast-store';

/** `early`: the texts are read at the click, without waiting for them. */
function DeferredHarness({ useFactory = false, early = false }: { useFactory?: boolean; early?: boolean }) {
  const t = useTranslations();
  const { dialogProps, confirm } = useConfirmDialog();

  const onAsk = async () => {
    if (useFactory) {
      answers.push(await confirm(() => ({
        title: t('remove_questions.delete_forever_title'),
        message: t('remove_questions.delete_forever_message'),
        confirmText: t('reader_actions.delete_forever'),
        variant: 'destructive',
      })));
      return;
    }
    if (!early && !isFullCatalogReady()) await waitForFullCatalog();
    answers.push(await confirm({
      title: t('remove_questions.delete_forever_title'),
      message: t('remove_questions.delete_forever_message'),
      confirmText: t('reader_actions.delete_forever'),
      variant: 'destructive',
    }));
  };

  return (
    <div>
      <button type="button" onClick={() => void onAsk()}>ask</button>
      <ConfirmDialog {...dialogProps} />
    </div>
  );
}

/** The question in the row it is about. `known`: one the first screen has the words for. */
function InPlaceHarness({ known = false, early = false }: { known?: boolean; early?: boolean }) {
  const t = useTranslations('remove_questions');
  const ask = useAskInPlace();
  const onAsk = async () => {
    const question = (): AskInPlaceOptions => ({
      at: 'row', variant: 'destructive', title: known ? t('delete_title', { count: 1 }) : t('delete_forever_title'),
      message: known ? t('delete_message', { count: 1 }) : t('delete_forever_message'), ...(known ? { confirmText: t('delete', { count: 1 }) } : {}),
    });
    answers.push(await ask.confirm(early ? question() : question));
  };
  return <>{ask.place('row', <button type="button" onClick={() => void onAsk()}>ask</button>)}{ask.fallback}</>;
}

let answers: boolean[] = [];
const toasts = () => useToastStore.getState().toasts.map(({ type, title }) => `${type} ${title}`);

const originalEnLoader = LOCALE_LOADERS.en;
const originalLocale = useLocaleStore.getState().locale;

beforeEach(() => {
  answers = [];
  useToastStore.setState({ toasts: [] });
  useLocaleStore.setState({ locale: 'en' });
  // Prevent the idle timer from loading before our test clicks "ask".
  (window as unknown as { __holdCatalogRest?: boolean }).__holdCatalogRest = true;
});

afterEach(() => {
  LOCALE_LOADERS.en = originalEnLoader;
  useLocaleStore.setState({ locale: originalLocale });
  delete (window as unknown as { __holdCatalogRest?: boolean }).__holdCatalogRest;
  vi.restoreAllMocks();
});

describe('ConfirmDialog waits for full locale catalog before opening (#2176)', () => {
  it('waits for the full catalog when opening Delete forever from a partial first-screen catalog', async () => {
    const partial = await loadFirstScreenCatalog('en', '/en/mail/folder/trash');
    let resolveFull!: (messages: Record<string, unknown>) => void;
    const loadSpy = vi.fn(() => new Promise<Record<string, unknown>>((resolve) => { resolveFull = resolve; }));
    LOCALE_LOADERS.en = loadSpy;

    render(
      <IntlProvider locale="en" messages={partial} partial>
        <DeferredHarness />
      </IntlProvider>,
    );

    expect(isFullCatalogReady()).toBe(false);
    fireEvent.click(screen.getByText('ask'));

    // Triggered immediately on demand without opening a blank dialog first.
    await waitFor(() => expect(loadSpy).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alertdialog')).toBeNull();

    resolveFull(await originalEnLoader());

    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Delete this message forever?');
    expect(dialog).toHaveTextContent("You can't get it back.");
    expect(screen.getByRole('button', { name: 'Delete forever' })).toBeInTheDocument();
    expect(isFullCatalogReady()).toBe(true);
  });

  it('re-evaluates a factory passed to useConfirmDialog once the full catalog lands', async () => {
    const partial = await loadFirstScreenCatalog('en', '/en/mail/folder/trash');
    let resolveFull!: (messages: Record<string, unknown>) => void;
    LOCALE_LOADERS.en = vi.fn(() => new Promise<Record<string, unknown>>((resolve) => { resolveFull = resolve; }));

    render(
      <IntlProvider locale="en" messages={partial} partial>
        <DeferredHarness useFactory />
      </IntlProvider>,
    );

    fireEvent.click(screen.getByText('ask'));
    await waitFor(() => expect(LOCALE_LOADERS.en).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alertdialog')).toBeNull();

    resolveFull(await originalEnLoader());

    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Delete this message forever?');
    expect(screen.getByRole('button', { name: 'Delete forever' })).toBeInTheDocument();
  });

  it.each([['a prepared question', false], ['a factory', true]])('does not ask when the texts fail to load, and says what helps: %s', async (_what, useFactory) => {
    const partial = await loadFirstScreenCatalog('en', '/en/mail/folder/trash');
    LOCALE_LOADERS.en = vi.fn().mockRejectedValue(new Error('offline'));

    render(
      <IntlProvider locale="en" messages={partial} partial>
        <DeferredHarness useFactory={useFactory} />
      </IntlProvider>,
    );

    fireEvent.click(screen.getByText('ask'));

    await waitFor(() => expect(toasts()).toEqual(["error This couldn't be loaded. Check your connection or reload the page."]));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(answers).toEqual([false]);
  });

  it('asks in the page only with its words, too', async () => {
    const partial = await loadFirstScreenCatalog('en', '/en/mail/folder/trash');
    LOCALE_LOADERS.en = vi.fn().mockRejectedValueOnce(new Error('offline')).mockImplementation(originalEnLoader);

    render(
      <IntlProvider locale="en" messages={partial} partial>
        <InPlaceHarness />
      </IntlProvider>,
    );

    fireEvent.click(screen.getByText('ask'));
    await waitFor(() => expect(toasts()).toEqual(["error This couldn't be loaded. Check your connection or reload the page."]));
    expect([screen.queryByRole('group'), answers]).toEqual([null, [false]]);

    // The next click finds them.
    fireEvent.click(screen.getByText('ask'));
    expect(await screen.findByRole('group')).toHaveTextContent("Delete this message forever?");
  });

  it.each([['a dialog', DeferredHarness], ['the page', InPlaceHarness]])('does not ask with words read before they came, in %s', async (_where, Harness) => {
    LOCALE_LOADERS.en = originalEnLoader;
    render(
      <IntlProvider locale="en" messages={await loadFirstScreenCatalog('en', '/en/mail/folder/trash')} partial>
        <Harness early />
      </IntlProvider>,
    );

    fireEvent.click(screen.getByText('ask'));
    await waitFor(() => expect(answers).toEqual([false]));
    expect([screen.queryByRole('alertdialog'), screen.queryByRole('group')]).toEqual([null, null]);
    expect(toasts()).toHaveLength(1);

    fireEvent.click(screen.getByText('ask'));
    expect(await screen.findByText('Delete this message forever?')).toBeInTheDocument();
  });

  it('still asks a question the first screen has the words for', async () => {
    const partial = await loadFirstScreenCatalog('en', '/en/mail/folder/trash');
    LOCALE_LOADERS.en = vi.fn().mockRejectedValue(new Error('offline'));

    render(
      <IntlProvider locale="en" messages={partial} partial>
        <InPlaceHarness known />
      </IntlProvider>,
    );

    fireEvent.click(screen.getByText('ask'));
    expect(await screen.findByRole('button', { name: 'Delete' })).toBeInTheDocument();
    expect(toasts()).toEqual([]);
  });
});
