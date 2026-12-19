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
import { useLocaleStore } from '@/stores/locale-store';

function DeferredHarness({ useFactory = false }: { useFactory?: boolean }) {
  const t = useTranslations();
  const { dialogProps, confirm } = useConfirmDialog();

  const onAsk = async () => {
    if (useFactory) {
      await confirm(() => ({
        title: t('remove_questions.delete_forever_title'),
        message: t('remove_questions.delete_forever_message'),
        confirmText: t('reader_actions.delete_forever'),
        variant: 'destructive',
      }));
      return;
    }
    if (!isFullCatalogReady()) await waitForFullCatalog();
    await confirm({
      title: t('remove_questions.delete_forever_title'),
      message: t('remove_questions.delete_forever_message'),
      confirmText: t('reader_actions.delete_forever'),
      variant: 'destructive',
    });
  };

  return (
    <div>
      <button type="button" onClick={() => void onAsk()}>ask</button>
      <ConfirmDialog {...dialogProps} />
    </div>
  );
}

const originalEnLoader = LOCALE_LOADERS.en;
const originalLocale = useLocaleStore.getState().locale;

beforeEach(() => {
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

  it('falls back safely without hanging or showing blank buttons when offline chunk load fails', async () => {
    const partial = await loadFirstScreenCatalog('en', '/en/mail/folder/trash');
    LOCALE_LOADERS.en = vi.fn().mockRejectedValue(new Error('offline'));

    render(
      <IntlProvider locale="en" messages={partial} partial>
        <DeferredHarness />
      </IntlProvider>,
    );

    fireEvent.click(screen.getByText('ask'));

    // Does not hang, and uses non-blank confirm_dialog fallbacks from the first-screen catalog.
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent?.trim().length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });
});
