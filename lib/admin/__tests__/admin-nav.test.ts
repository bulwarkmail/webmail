import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ADMIN_PAGES, ADMIN_PAGE_IDS, adminPath, isAdminPageId, isAdminPanelPath, parseAdminPath } from '../admin-nav';

describe('admin page URLs', () => {
  it('reads the page and the detail from a pathname', () => {
    expect(parseAdminPath('/admin')).toEqual({ page: null, detail: null });
    expect(parseAdminPath('/admin/')).toEqual({ page: null, detail: null });
    expect(parseAdminPath('/admin/settings')).toEqual({ page: 'settings', detail: null });
    expect(parseAdminPath('/admin/plugins/jitsi-meet')).toEqual({ page: 'plugins', detail: 'jitsi-meet' });
    expect(parseAdminPath('/admin/marketplace/quick-reply')).toEqual({ page: 'marketplace', detail: 'quick-reply' });
  });

  it('decodes a detail id and keeps slashes inside it', () => {
    expect(parseAdminPath('/admin/plugins/acme%2Fwidget')).toEqual({ page: 'plugins', detail: 'acme/widget' });
    expect(parseAdminPath('/admin/plugins/acme/widget')).toEqual({ page: 'plugins', detail: 'acme/widget' });
  });

  it('ignores a detail on pages that have none, and an unknown page', () => {
    expect(parseAdminPath('/admin/settings/anything')).toEqual({ page: 'settings', detail: null });
    expect(parseAdminPath('/admin/nope')).toEqual({ page: null, detail: null });
  });

  it('tells the panel pages from the routes of their own (#1963)', () => {
    expect(isAdminPanelPath('/admin')).toBe(true);
    expect(isAdminPanelPath('/admin/')).toBe(true);
    expect(isAdminPanelPath('/admin/plugins/jitsi-meet?tab=config')).toBe(true);
    expect(isAdminPanelPath('/admin/change-password')).toBe(false);
    expect(isAdminPanelPath('/admin/change-password#form')).toBe(false);
    expect(isAdminPanelPath('/admin/login?next=%2Fadmin')).toBe(false);
    expect(isAdminPanelPath('/administration')).toBe(false);
  });

  it('is null outside the admin tree', () => {
    expect(parseAdminPath('/mail')).toBeNull();
    expect(parseAdminPath('/administration')).toBeNull();
    expect(parseAdminPath('/en/admin')).toBeNull();
  });

  it('builds the paths it parses', () => {
    expect(adminPath()).toBe('/admin');
    expect(adminPath(null)).toBe('/admin');
    expect(adminPath('policy')).toBe('/admin/policy');
    expect(adminPath('themes', 'nord')).toBe('/admin/themes/nord');
    expect(adminPath('plugins', 'acme/widget')).toBe('/admin/plugins/acme%2Fwidget');
    for (const id of ADMIN_PAGE_IDS) {
      expect(parseAdminPath(adminPath(id))).toEqual({ page: id, detail: null });
    }
    expect(parseAdminPath(adminPath('plugins', 'acme/widget'))).toEqual({ page: 'plugins', detail: 'acme/widget' });
  });

  it('knows its page ids', () => {
    expect(isAdminPageId('plugins')).toBe(true);
    expect(isAdminPageId('login')).toBe(false);
    expect(isAdminPageId(null)).toBe(false);
  });

  it('lists every section of the policy page, so the admin search finds it', () => {
    const source = readFileSync(join(process.cwd(), 'app/(main)/admin/_pages/policy.tsx'), 'utf8');
    const pageIds = [...source.matchAll(/<SettingsSection\s+id="([^"]+)"/g)].map((m) => m[1]);
    expect(pageIds.length).toBeGreaterThan(0);
    const navIds = ADMIN_PAGES.find((p) => p.id === 'policy')!.sections.map((s) => s.id);
    for (const id of pageIds) expect(navIds).toContain(id);
  });

  it('lists every section of the organisation pages, so the admin search finds it', () => {
    const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
    for (const page of ADMIN_PAGES.filter((p) => p.id.startsWith('org-'))) {
      const source = read(`app/(main)/admin/_pages/${page.id}.tsx`);
      const sections = [...source.matchAll(/from '@\/components\/admin\/org\/sections\/([^']+)'/g)]
        .map((m) => read(`components/admin/org/sections/${m[1]}.tsx`));
      const pageIds = [source, ...sections].flatMap((s) => [...s.matchAll(/<SettingsSection\s+id="([^"]+)"/g)].map((m) => m[1]));
      expect(pageIds.length, page.id).toBeGreaterThan(0);
      const navIds = page.sections.map((s) => s.id);
      for (const id of pageIds) expect(navIds, page.id).toContain(id);
    }
  });

  it('registers every page once, with the detail flag only where a detail page exists', () => {
    expect(ADMIN_PAGES.map((p) => p.id)).toEqual([...ADMIN_PAGE_IDS]);
    expect(ADMIN_PAGES.filter((p) => p.hasDetail).map((p) => p.id)).toEqual(['plugins', 'themes', 'marketplace']);
    for (const page of ADMIN_PAGES) {
      const ids = page.sections.map((s) => s.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it('has a name in the catalog for every page and section, which the sidebar and the page heading read', () => {
    const nav = JSON.parse(readFileSync(join(process.cwd(), 'locales/en/common.json'), 'utf8')).admin.nav;
    for (const page of ADMIN_PAGES) {
      expect(nav.labels[page.id], page.id).toEqual(expect.any(String));
      expect(nav.descriptions[page.id], page.id).toEqual(expect.any(String));
      for (const section of page.sections) {
        expect(nav.sections[page.id]?.[section.id], `${page.id}.${section.id}`).toEqual(expect.any(String));
      }
    }
  });
});
