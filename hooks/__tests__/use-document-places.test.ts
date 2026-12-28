import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useDocumentPlaces } from '../use-document-places';

vi.mock('@/hooks/use-is-embedded', () => ({ useIsEmbedded: () => true }));
vi.mock('@/hooks/use-popouts-available', () => ({ usePopoutsAvailable: () => true }));
vi.mock('@/lib/popout/support', () => ({ documentWindowsAvailable: () => true }));
vi.mock('@/hooks/use-wopi-status', () => ({ knownWopiStatus: () => ({ editExtensions: ['xlsx'] }) }));

it('also offers a browser tab for editable office files in Tabs', () => {
  const { result } = renderHook(useDocumentPlaces);
  const sheet = { name: 'Budget.XLSX', inEditor: true };
  const places = (file: typeof sheet & { readOnly?: boolean }) => result.current(file).map(entry => entry.options.place);
  expect(places(sheet)).toEqual(['here', 'here', 'browser-tab']);
  expect(places({ ...sheet, readOnly: true })).toEqual(['here', 'here']);
  expect(places({ name: 'Report.pdf', inEditor: true })).toEqual(['here', 'here']);
});
