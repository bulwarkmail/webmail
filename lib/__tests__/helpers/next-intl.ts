/**
 * Stand-ins for next-intl, for `vi.mock`:
 *
 *   vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).english());
 *
 * Without a mock of its own a test gets the one in vitest.setup.ts, which answers every text with
 * its key. Import nothing here that loads next-intl or the module under test: the factory would
 * wait for itself.
 */
const locale = () => 'en';
const formatter = { dateTime: (d: Date | string) => String(d), relativeTime: (d: Date | string) => String(d), number: (n: number) => String(n) };

/** The English texts, as a user reads them. */
export async function english() {
  const { createTranslator } = await import('use-intl/core');
  const messages = (await import('@/locales/en/common.json')).default;
  return {
    useTranslations: (namespace?: string) => createTranslator({ locale: 'en', messages, namespace: namespace as never }),
    useLocale: locale,
    useFormatter: () => formatter,
  };
}

/** The key, then the values: `move_to Archive`. The same function on every render. */
export function keysWithValues() {
  const t = (key: string, values?: Record<string, unknown>) => (values ? `${key} ${Object.values(values).join(' ')}` : key);
  return { useTranslations: () => t, useLocale: locale, useFormatter: () => formatter };
}
