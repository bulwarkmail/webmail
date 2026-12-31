// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://webmail.example/en/mail?impersonated=1"}
import { expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import * as browserNavigation from '@/lib/browser-navigation';
import { IMPERSONATION_MARKER_COOKIE } from '@/lib/impersonation/marker-cookie';
import { ImpersonationReconciler } from '../impersonation-reconciler';

// Over HTTPS the marker cookie can have any SameSite. jsdom keeps one either way, so this looks at
// what the page writes.

it('deletes the marker cookie with flags that fit any SameSite', () => {
  const replace = vi.spyOn(browserNavigation, 'replaceWindowLocation').mockImplementation(() => {});
  document.cookie = `${IMPERSONATION_MARKER_COOKIE}=1; path=/; SameSite=None; Secure`;
  const written = vi.spyOn(document, 'cookie', 'set');

  render(<ImpersonationReconciler />);

  expect(written.mock.calls).toEqual([[`${IMPERSONATION_MARKER_COOKIE}=; Max-Age=0; path=/; SameSite=None; Secure`]]);
  written.mockRestore();
  expect(document.cookie).not.toContain(IMPERSONATION_MARKER_COOKIE);
  expect(replace).toHaveBeenCalledWith('/en/mail');
});
