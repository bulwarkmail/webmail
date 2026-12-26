/** next-intl, for `vi.mock`: the key with its values as JSON, and a route as "A to B", as a card draws it. */
export const keysAndRoutes = () => ({
  useTranslations: () => (key: string, params?: Record<string, unknown>) => {
    if (key === 'route') return `${params!.from} to ${params!.to}`;
    return params ? `${key}${JSON.stringify(params)}` : key;
  },
  useLocale: () => 'en',
});
