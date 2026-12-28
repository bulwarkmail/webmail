import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RouteSkeleton } from '../route-skeleton';
import { BottomBarSkeleton, RailSkeleton } from '../shell';
import { AdminSkeleton, type AdminSkeletonNames } from '../admin-skeleton';
import en from '@/locales/en/common.json';
import type { BootSurface } from '@/lib/boot-skeleton/surfaces';

function dom(html: string) {
  const container = document.createElement('div');
  container.innerHTML = html;
  return container;
}

/** The names the admin shell hands the skeleton, in English. */
const NAMES: AdminSkeletonNames = {
  page: (id) => (en.admin.nav.labels as Record<string, string>)[id],
  description: (id) => (en.admin.nav.descriptions as Record<string, string>)[id],
  group: (group) => (group === 'top' ? null : en.admin.nav.groups[group]),
};

const css = readFileSync(join(process.cwd(), 'app/boot-skeleton.css'), 'utf8');

// A signed-in page drawn for a visitor with nothing stored: the boot script
// sets data-boot-auth="out", and the CSS swaps the app's frame for the
// login card, the page the app is about to send them to.
describe('signed-in pages for a signed-out visitor', () => {
  it('boot-out matches data-boot-auth="out"', () => {
    expect(css).toMatch(/@custom-variant boot-out \(&:where\(\[data-boot-auth="out"\] \*\)\);/);
  });

  it.each<BootSurface>(['mail', 'calendar', 'contacts', 'files', 'apps', 'settings'])('%s carries the login card, shown only with boot-out', (surface) => {
    const container = dom(renderToString(<RouteSkeleton surface={surface} label="Loading" />));
    const login = container.querySelector('[data-boot-skeleton="login"]');
    expect(login).not.toBeNull();
    // Hidden unless the page is marked signed out.
    expect(login!.parentElement!.className.split(' ')).toEqual(expect.arrayContaining(['hidden', 'boot-out:block']));
    // The card itself, in the login page's frame: two fields and the button.
    expect(login!.querySelector('.login-frame .login-card')).not.toBeNull();
    expect(login!.querySelectorAll('.login-card .h-10').length).toBeGreaterThanOrEqual(3);
    // And the accessibility button the login page will have in its corner.
    expect(login!.querySelector('.fixed.bottom-4.end-4')).not.toBeNull();
    // And the app's own frame goes away then.
    const app = container.querySelector(`[data-boot-skeleton="${surface}"]`);
    expect(app!.className.split(' ')).toContain('boot-out:hidden');
  });
});

describe('login skeleton', () => {
  // The login page renders the real accessibility button itself.
  it('leaves the accessibility button to the login page', () => {
    const container = dom(renderToString(<RouteSkeleton surface="login" label="Loading" />));
    expect(container.querySelector('.fixed')).toBeNull();
  });
});

describe('admin skeleton', () => {
  it('draws the page list with its real names and the open page current', () => {
    const container = dom(renderToString(<AdminSkeleton page="branding" label="Loading" names={NAMES} />));
    const text = container.textContent ?? '';
    for (const name of ['Server', 'Branding', 'Users', 'Features and settings', 'Extensions', 'System', 'Audit log']) {
      expect(text).toContain(name);
    }
    const current = [...container.querySelectorAll('.bg-primary\\/12')].map((el) => el.textContent);
    expect(current).toEqual(['Branding']);
  });

  // The panel has no overview: the sidebar starts with Server, and /admin
  // marks no entry until the shell knows which page to open.
  it('has no overview entry and marks nothing current at /admin', () => {
    const container = dom(renderToString(<AdminSkeleton page={null} label="Loading" names={NAMES} />));
    expect(container.textContent).not.toContain('Overview');
    const desktop = container.querySelector('.desk\\:flex')!;
    expect(desktop.querySelectorAll('.bg-primary\\/12')).toHaveLength(0);
    expect(desktop.textContent).not.toContain(en.admin.nav.descriptions.settings);
  });

  it('draws bars for the names before a catalog is there', () => {
    const container = dom(renderToString(<AdminSkeleton page="branding" label="Loading" />));
    const text = container.textContent ?? '';
    for (const name of ['Server', 'Branding', 'Users', 'Audit log']) expect(text).not.toContain(name);
    expect(container.querySelector('.bg-primary\\/12 .sk-shape')).not.toBeNull();
  });

  it('shows the phone list at /admin and the page below it', () => {
    const index = dom(renderToString(<AdminSkeleton page={null} />));
    const detail = dom(renderToString(<AdminSkeleton page="logs" />));
    const phone = (c: HTMLElement) => c.querySelector('.desk\\:hidden')!;
    // Index: the list (with its chevrons) is shown, the page column hidden.
    expect(phone(index).querySelector('.p-4')!.className).toContain('hidden');
    expect(phone(detail).querySelector('.p-4')!.className).not.toContain('hidden');
    // Unknown page (a connector link): the boot script's pane attribute decides.
    const unknown = dom(renderToString(<AdminSkeleton />));
    expect(phone(unknown).querySelector('.p-4')!.className).toContain('boot-open:block');
  });
});

describe('rail with the admin panel current', () => {
  it('always draws the admin entry, as current', () => {
    const rail = dom(renderToString(<RailSkeleton active="admin" />));
    const shield = rail.querySelector('.bg-primary\\/10')!;
    expect(shield).not.toBeNull();
    expect(shield.className).not.toContain('hidden');
    // Without it, only the last session's hint shows the entry.
    const plain = dom(renderToString(<RailSkeleton active="mail" />));
    expect(plain.innerHTML).toContain('boot-rail-admin:flex');
  });

  it('gates compose, quota, and account placeholders on rail hints for admin', () => {
    expect(css).toMatch(/@custom-variant boot-has-rail \(&:where\(\[data-boot-rail\] \*\)\);/);

    const adminRail = dom(renderToString(<RailSkeleton active="admin" />));
    const adminCompose = adminRail.querySelector('.bg-primary.text-primary-foreground')!;
    expect(adminCompose.className.split(/\s+/)).toEqual(expect.arrayContaining(['hidden', 'boot-has-rail:flex']));
    const adminCircles = [...adminRail.querySelectorAll('.rounded-full.w-8.h-8')];
    expect(adminCircles).toHaveLength(2);
    expect(adminCircles[0].className.split(/\s+/)).toEqual(expect.arrayContaining(['hidden', 'boot-rail-quota:block']));
    expect(adminCircles[1].closest('.items-center')!.className.split(/\s+/)).toEqual(expect.arrayContaining(['hidden', 'boot-has-rail:flex']));

    const mailRail = dom(renderToString(<RailSkeleton active="mail" />));
    const mailCompose = mailRail.querySelector('.bg-primary.text-primary-foreground')!;
    expect(mailCompose.className.split(/\s+/)).not.toContain('hidden');
    const mailCircles = [...mailRail.querySelectorAll('.rounded-full.w-8.h-8')];
    expect(mailCircles).toHaveLength(2);
    expect(mailCircles[1].closest('.items-center')!.className.split(/\s+/)).not.toContain('hidden');
  });

  it('adds Admin to the bottom bar before Settings', () => {
    const bar = dom(renderToString(<BottomBarSkeleton active="admin" labels={{ mail: 'Mail', admin: 'Admin', settings: 'Settings' }} />));
    const labels = [...bar.querySelectorAll('span.truncate')].map((el) => el.textContent);
    expect(labels.slice(-2)).toEqual(['Admin', 'Settings']);
    const plain = dom(renderToString(<BottomBarSkeleton active="mail" labels={{ admin: 'Admin' }} />));
    expect(plain.textContent).not.toContain('Admin');
  });
});
