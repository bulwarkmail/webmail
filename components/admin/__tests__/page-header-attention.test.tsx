import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

let pathname = '/admin/settings';
vi.mock('next/navigation', () => ({ usePathname: () => pathname }));

import { AdminPageHeader } from '../page-header';
import { AdminShellContext } from '../shell-context';
import type { AdminAttention } from '../admin-status';

const attention: AdminAttention[] = [
  { page: 'settings', title: 'Nobody can sign in yet', body: 'Enter the JMAP server URL below.' },
  { page: 'license', body: 'Licence: expired. Nothing is switched off.' },
];

function header(props: Partial<Parameters<typeof AdminPageHeader>[0]> = {}) {
  return (
    <AdminShellContext.Provider value={{ saveBarHost: null, refreshBadges: () => {}, attention }}>
      <AdminPageHeader title="Server" description="How this Bulwark connects" {...props} />
    </AdminShellContext.Provider>
  );
}

// /admin opens the page that needs the admin; the page says why, under its title.
describe('AdminPageHeader attention', () => {
  beforeEach(() => { pathname = '/admin/settings'; });

  it('shows what on this page needs the admin, and nothing of the other pages', () => {
    render(header());
    const notices = screen.getAllByTestId('admin-attention');
    expect(notices).toHaveLength(1);
    expect(notices[0].textContent).toBe('Nobody can sign in yetEnter the JMAP server URL below.');
    expect(screen.queryByText(/Licence:/)).toBeNull();
  });

  it('shows a notice without a title as its text alone', () => {
    pathname = '/admin/license';
    render(header({ title: 'Licence' }));
    expect(screen.getByTestId('admin-attention').textContent).toBe('Licence: expired. Nothing is switched off.');
  });

  it('leaves detail pages and pages without attention alone', () => {
    pathname = '/admin/logs';
    const { unmount } = render(header({ title: 'Audit log' }));
    expect(screen.queryByTestId('admin-attention')).toBeNull();
    unmount();
    pathname = '/admin/settings';
    render(header({ back: { href: '/admin', label: 'Admin' } }));
    expect(screen.queryByTestId('admin-attention')).toBeNull();
  });

  it('draws nothing outside the shell', () => {
    render(<AdminPageHeader title="Server" />);
    expect(screen.queryByTestId('admin-attention')).toBeNull();
  });
});
