import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTranslator } from 'use-intl/core';
import { shellLabels } from '../languages';
import { certificateLabels } from '../certificate-labels';
import { updateLabels } from '../update-labels';

/**
 * The real catalogs through the real formatter, which the vitest next-intl mock isn't.
 * A string that needs a value and doesn't get one is an error here. In the app it's a
 * logged error, and the desktop's menu would show the key instead of the label.
 */
const LOCALES_DIR = join(process.cwd(), 'locales');
const LOCALES = readdirSync(LOCALES_DIR, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);

function labelsFor(locale: string): { labels: Record<string, string>; errors: string[] } {
  const messages = JSON.parse(readFileSync(join(LOCALES_DIR, locale, 'common.json'), 'utf8'));
  const errors: string[] = [];
  const t = createTranslator({
    locale,
    messages,
    onError: (error) => { errors.push(`${locale}: ${error.message.slice(0, 160)}`); },
  });
  return { labels: shellLabels(t as unknown as Parameters<typeof shellLabels>[0]), errors };
}

describe('the labels the desktop shell gets', () => {
  it('finds every language', () => {
    expect(LOCALES.length).toBeGreaterThanOrEqual(30);
  });

  it.each(LOCALES)('%s: every string formats, with no value missing', (locale) => {
    const { labels, errors } = labelsFor(locale);
    expect(errors).toEqual([]);
    for (const [name, label] of Object.entries(labels)) {
      expect(label, name).not.toMatch(/^[\w-]+(\.[\w-]+)+$/);
      expect(label.trim(), name).not.toBe('');
    }
  });

  it.each(LOCALES)('%s: the print preview\'s text keeps the page count and the file name for the shell to fill in', (locale) => {
    const { labels } = labelsFor(locale);
    expect(labels.printPagesMany).toContain('{count}');
    expect(labels.printPagesInvalid).toContain('{count}');
    expect(labels.printSaveFailedTitle).toContain('{name}');
    expect(labels.printSystemDialog.endsWith('…')).toBe(true);
  });

  it('names the print preview in German', () => {
    expect(labelsFor('de').labels.printTitle).toBe('Drucken');
    expect(labelsFor('de').labels.printPagesMany).toBe('{count} Seiten');
  });

  it('names File > Unlock, which the menus offer while the app is locked', () => {
    expect(labelsFor('de').labels.menuUnlock).toBe('Entsperren');
    expect(labelsFor('en').labels.menuUnlock).toBe('Unlock');
  });

  // settings-p3-18: Edit > Search on a settings page searches the settings.
  it('names Edit > Search for a settings page', () => {
    expect(labelsFor('en').labels.menuSearchSettings).toBe('Search settings');
    expect(labelsFor('de').labels.menuSearchSettings).not.toBe(labelsFor('de').labels.menuSearch);
  });

  it.each(LOCALES)('%s: leaves the shell its placeholders to fill in', (locale) => {
    const { labels } = labelsFor(locale);
    expect(labels.contextAddToDictionary).toContain('{word}');
    expect(labels.unsentMany).toContain('{count}');
  });
});

const en = JSON.parse(readFileSync(join(LOCALES_DIR, 'en', 'common.json'), 'utf8')).desktop_updates as Record<string, string>;

describe('the certificate picker text the shell gets', () => {
  const picker = JSON.parse(readFileSync(join(LOCALES_DIR, 'en', 'common.json'), 'utf8')).desktop_certificates as Record<string, string>;

  it('keeps the placeholders the shell fills in itself', () => {
    const labels = certificateLabels((key, values) => {
      const text = picker[key.replace('desktop_certificates.', '')];
      return Object.entries(values ?? {}).reduce((out, [name, value]) => out.replaceAll(`{${name}}`, value), text);
    });
    expect(labels.certificateTitle).toBe('{host} asks for a certificate');
    expect(labels.certificateRemember).toBe('Remember this for {host}');
    expect(labels.certificateIssued).toBe('Issued by {issuer}, valid until {date}');
    expect(Object.keys(labels).sort()).toEqual(['certificateDetail', 'certificateIssued', 'certificateMore', 'certificateNone', 'certificateRemember', 'certificateTitle']);
    expect(Object.values(labels).every((text) => typeof text === 'string' && text.length > 0)).toBe(true);
  });

  it('goes out with the labels of the menus', () => {
    expect(shellLabels((key) => key).certificateNone).toBe('desktop_certificates.picker_none');
  });
});

describe('the updater text the shell gets', () => {
  it('keeps the placeholders the shell fills in itself', () => {
    const labels = updateLabels((key, values) => {
      const text = en[key.replace('desktop_updates.', '')];
      return Object.entries(values ?? {}).reduce((out, [name, value]) => out.replaceAll(`{${name}}`, value), text);
    });
    expect(labels.menuUpdateAvailable).toBe('Bulwark {version} is available');
    expect(labels.updateOlderDetail).toContain('{current}');
    expect(labels.updateOlderDetail).toContain('{target}');
    expect(Object.values(labels).every((text) => typeof text === 'string' && text.length > 0)).toBe(true);
  });

  it('goes out with the labels of the menus', () => {
    const labels = shellLabels((key) => key);
    expect(labels.menuRestartToUpdate).toBe('desktop_updates.shell_restart');
    expect(labels.updateReadyTitle).toBe('desktop_updates.shell_ready_title');
    expect(labels.menuFile).toBe('desktopUi.menu.file');
  });
});
