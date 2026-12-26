import { beforeEach, describe, expect, it } from 'vitest';
import { useSettingsStore } from '../settings-store';
import { migrateAttachmentKeywordsDefault, migrateCalendarTasksDefault, migrateSettings } from '../settings-migrations';
import { DEFAULT_SETTINGS, undoSendOptions } from '../settings-state';
import { usePolicyStore } from '../policy-store';
import { DEFAULT_POLICY } from '@/lib/admin/types';

// How settings stored, exported or synced by older builds become this
// build's: defaults that changed, settings that are gone, old copies.

const settings = () => useSettingsStore.getState();
const migrate = (state: Record<string, unknown>, version: number) =>
  migrateSettings(state, version) as unknown as Record<string, unknown>;
const imports = (blob: Record<string, unknown>) => settings().importSettings(JSON.stringify(blob));

function storeLocally(state: Record<string, unknown>, version: number) {
  localStorage.setItem('settings-storage', JSON.stringify({ state, version }));
}

beforeEach(() => {
  localStorage.clear();
  settings().resetToDefaults();
});

describe('reduce motion setting (#1215)', () => {
  it('marks the page so the stylesheet can stop every animation, and unmarks it again', () => {
    settings().updateSetting('reduceMotion', 'on');
    expect(document.documentElement.dataset.motion).toBe('reduce');

    settings().updateSetting('reduceMotion', 'system');
    expect(document.documentElement.dataset.motion).toBeUndefined();

    settings().updateSetting('reduceMotion', 'off');
    expect(document.documentElement.dataset.motion).toBe('full');
  });

  it('carries the old Animations switch over to Reduce motion', () => {
    const off = migrate({ animationsEnabled: false, explicitSettings: ['animationsEnabled'] }, 8);
    expect(off.reduceMotion).toBe('on');
    expect(off.animationsEnabled).toBeUndefined();
    expect(off.explicitSettings).toEqual(['reduceMotion']);

    expect(migrate({ animationsEnabled: true, explicitSettings: [] }, 8).reduceMotion).toBe('system');
  });

  it('reads the old switch from a settings file exported by an older build', () => {
    settings().updateSetting('reduceMotion', 'system');
    expect(imports({ animationsEnabled: false })).toBe(true);
    expect(settings().reduceMotion).toBe('on');
  });
});

// #1672: common German phrasings ("in der Anlage", "beigefügt", ...) didn't
// trigger the attachment reminder.
describe('German words for the attachment reminder (#1672)', () => {
  const defaults = () => settings().attachmentReminderKeywords;
  // As the composer and the quick reply match: the word anywhere in the text.
  const reminds = (text: string) => defaults().some((kw) => text.toLowerCase().includes(kw.toLowerCase()));
  const before1672 = () =>
    defaults().filter((kw) => !['beigefügt', 'beiliegend', 'angefügt', 'in der anlage', 'als anlage'].includes(kw));

  it.each([
    'In der Anlage finden Sie das Angebot.',
    'Die Rechnung habe ich als Anlage mitgeschickt.',
    'Beigefügt erhalten Sie den Vertrag.',
    'Die beigefügten Unterlagen bitte prüfen.',
    'Beiliegend die Präsentation von gestern.',
    'Ich habe das Protokoll angefügt.',
  ])('reminds on "%s"', (text) => {
    expect(reminds(text)).toBe(true);
  });

  it.each([
    'Ich überlege eine Geldanlage in Fonds.',
    'Die Solaranlage läuft seit Montag.',
    'Wir leihen uns einen Anhänger für den Umzug.',
  ])('stays quiet on "%s"', (text) => {
    expect(reminds(text)).toBe(false);
  });

  it('keeps a list the user changed', () => {
    const own = [...before1672(), 'unterlagen'];
    const state: Record<string, unknown> = { attachmentReminderKeywords: own, explicitSettings: ['attachmentReminderKeywords'] };
    migrateAttachmentKeywordsDefault(state);
    expect(state.attachmentReminderKeywords).toEqual(own);

    const chosenOld: Record<string, unknown> = { attachmentReminderKeywords: before1672(), explicitSettings: ['attachmentReminderKeywords'] };
    migrateAttachmentKeywordsDefault(chosenOld);
    expect(chosenOld.attachmentReminderKeywords).toEqual(before1672());
  });

  it('takes the new list from a server copy or an older stored version', () => {
    expect(imports({ attachmentReminderKeywords: before1672(), explicitSettings: [] })).toBe(true);
    expect(settings().attachmentReminderKeywords).toContain('beigefügt');
    const out = migrate({ attachmentReminderKeywords: before1672(), explicitSettings: [] }, 16);
    expect(out.attachmentReminderKeywords).toContain('in der anlage');
  });
});

// pim-8: tasks were off by default and hard to find. They are on where the
// server has calendars; a user who switched them off keeps them off.
describe('tasks on by default (pim-8)', () => {
  it('keeps tasks off for a user who switched them off', () => {
    const state: Record<string, unknown> = { enableCalendarTasks: false, explicitSettings: ['enableCalendarTasks'] };
    migrateCalendarTasksDefault(state);
    expect(state.enableCalendarTasks).toBe(false);
  });

  it('does not take the old default from before explicitSettings existed as chosen', () => {
    const out = migrate({ enableCalendarTasks: false }, 7);
    expect(out.enableCalendarTasks).toBe(true);
    expect(out.explicitSettings).not.toContain('enableCalendarTasks');
  });

  it('turns them on in a server copy or export from an older build, and off stays off when chosen', () => {
    expect(imports({ enableCalendarTasks: false, explicitSettings: [] })).toBe(true);
    expect(settings().enableCalendarTasks).toBe(true);
    expect(imports({ enableCalendarTasks: false, explicitSettings: ['enableCalendarTasks'] })).toBe(true);
    expect(settings().enableCalendarTasks).toBe(false);
  });
});

// #2179: unified mailbox spans every signed-in login by default; an explicit
// opt-out stays off.
describe('cross-account unified mailbox default (#2179)', () => {
  it('turns on unifiedCrossAccount when false was only the old default', () => {
    expect(migrate({ unifiedCrossAccount: false, explicitSettings: [] }, 17).unifiedCrossAccount).toBe(true);
  });

  it('keeps unifiedCrossAccount off when the user explicitly disabled it', () => {
    expect(migrate({ unifiedCrossAccount: false, explicitSettings: ['unifiedCrossAccount'] }, 17).unifiedCrossAccount).toBe(false);
  });
});

// Deleting several messages asked by default before; now it doesn't, since its
// toast has Undo. Who turned the question on keeps it.
describe('the question before deleting several messages', () => {
  const old = { confirmBulkDelete: true, explicitSettings: [] };
  const chosen = { confirmBulkDelete: true, explicitSettings: ['confirmBulkDelete'] };

  it('goes when it was only the old default, and stays when the user chose it', () => {
    expect(DEFAULT_SETTINGS.confirmBulkDelete).toBe(false);
    expect(migrate({ ...old }, 18).confirmBulkDelete).toBe(false);
    expect(migrate({ ...chosen }, 18).confirmBulkDelete).toBe(true);
    // From before choices were recorded: on was everybody's.
    expect(migrate({ confirmBulkDelete: true }, 7)).toMatchObject({ confirmBulkDelete: false, explicitSettings: [] });
  });

  it("isn't brought back by another device's server copy that has the old default", () => {
    const load = (blob: Record<string, unknown>) => settings().importSettings(JSON.stringify(blob), { serverAccountId: 'acct-1' });
    expect(load(old)).toBe(true);
    expect(settings().confirmBulkDelete).toBe(false);
    expect(load(chosen)).toBe(true);
    expect(settings().confirmBulkDelete).toBe(true);
    expect(settings().explicitSettings).toContain('confirmBulkDelete');
  });

  it.each([
    ['sets', { defaults: { confirmBulkDelete: true } }],
    ['locks', { restrictions: { confirmBulkDelete: { locked: true, value: true } } }],
  ])('stays on where the organisation %s it', (_how, policy) => {
    try {
      usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, ...policy }, loaded: true });
      expect(imports(old)).toBe(true);
      expect(settings().confirmBulkDelete).toBe(true);
    } finally {
      usePolicyStore.setState({ policy: { ...DEFAULT_POLICY }, loaded: false });
    }
  });
});

// The focus outline is off by default; it was Normal before. Normal that the
// user never picked turns off, Normal they picked stays.
describe('focus outline default', () => {
  it('turns the outline off for someone who never chose Normal', () => {
    expect(migrate({ focusRing: 'normal', explicitSettings: [] }, 15).focusRing).toBe('off');
  });

  it('keeps Normal that the user chose', () => {
    expect(migrate({ focusRing: 'normal', explicitSettings: ['focusRing'] }, 15).focusRing).toBe('normal');
  });

  it('keeps a thicker outline, chosen or from a preset', () => {
    expect(migrate({ focusRing: 'thick', explicitSettings: [] }, 15).focusRing).toBe('thick');
    expect(migrate({ focusRing: 'extra', explicitSettings: ['focusRing'] }, 15).focusRing).toBe('extra');
  });

  it('keeps the outline of someone who switched on Always show focus', () => {
    const out = migrate({ focusRing: 'normal', focusAlwaysVisible: true, explicitSettings: ['focusAlwaysVisible'] }, 15);
    expect(out.focusRing).toBe('normal');
  });

  it('does not take Normal from before explicitSettings existed as chosen', () => {
    const out = migrate({ focusRing: 'normal' }, 7);
    expect(out.focusRing).toBe('off');
    expect(out.explicitSettings).not.toContain('focusRing');
  });

  it('turns the outline off in a server copy or export from an older build', () => {
    expect(imports({ focusRing: 'normal', explicitSettings: [] })).toBe(true);
    expect(settings().focusRing).toBe('off');

    expect(imports({ focusRing: 'normal', explicitSettings: ['focusRing'] })).toBe(true);
    expect(settings().focusRing).toBe('normal');
  });

  it('marks Off on <html> as chosen once the user picks it, and as the default again after a reset', () => {
    const html = document.documentElement;
    expect(html.dataset.focusRing).toBe('off');
    expect(html.dataset.focusRingChosen).toBeUndefined();

    settings().updateSetting('focusRing', 'off');
    expect(html.dataset.focusRing).toBe('off');
    expect(html.dataset.focusRingChosen).toBe('on');

    settings().resetSettings(['focusRing']);
    expect(html.dataset.focusRing).toBe('off');
    expect(html.dataset.focusRingChosen).toBeUndefined();
  });
});

// The new mail sound defaults to Involved; 'default' is the beep, which was
// the default before.
describe('notification sound default', () => {
  it('moves a beep the user never picked to Involved', () => {
    expect(migrate({ notificationSoundChoice: 'default', explicitSettings: [] }, 9).notificationSoundChoice).toBe('involved');
  });

  it('keeps a beep the user picked', () => {
    const out = migrate({ notificationSoundChoice: 'default', explicitSettings: ['notificationSoundChoice'] }, 9);
    expect(out.notificationSoundChoice).toBe('default');
  });

  it('keeps any other sound the user picked', () => {
    expect(migrate({ notificationSoundChoice: 'relax', explicitSettings: [] }, 9).notificationSoundChoice).toBe('relax');
  });

  it('does not take the beep from before explicitSettings existed as chosen', () => {
    const out = migrate({ notificationSoundChoice: 'default' }, 7);
    expect(out.notificationSoundChoice).toBe('involved');
    expect(out.explicitSettings).not.toContain('notificationSoundChoice');
  });

  it('moves the beep along in a server copy or export from an older build', () => {
    expect(imports({ notificationSoundChoice: 'default', explicitSettings: [] })).toBe(true);
    expect(settings().notificationSoundChoice).toBe('involved');

    expect(imports({ notificationSoundChoice: 'default' })).toBe(true);
    expect(settings().notificationSoundChoice).toBe('involved');
    expect(settings().explicitSettings).not.toContain('notificationSoundChoice');

    expect(imports({ notificationSoundChoice: 'default', explicitSettings: ['notificationSoundChoice'] })).toBe(true);
    expect(settings().notificationSoundChoice).toBe('default');
  });
});

// List rows are plain by default; tinting them by the first tag color was
// the default before.
describe('tint list rows by tag default', () => {
  it('turns off a tint the user never switched on', () => {
    expect(migrate({ tintListRowsByTag: true, explicitSettings: [] }, 10).tintListRowsByTag).toBe(false);
  });

  it('keeps a tint the user switched on', () => {
    const out = migrate({ tintListRowsByTag: true, explicitSettings: ['tintListRowsByTag'] }, 10);
    expect(out.tintListRowsByTag).toBe(true);
  });

  it('does not take the tint from before explicitSettings existed as chosen', () => {
    const out = migrate({ tintListRowsByTag: true }, 7);
    expect(out.tintListRowsByTag).toBe(false);
    expect(out.explicitSettings).not.toContain('tintListRowsByTag');
  });

  it('turns the tint off in a server copy or export from an older build', () => {
    expect(imports({ tintListRowsByTag: true, explicitSettings: [] })).toBe(true);
    expect(settings().tintListRowsByTag).toBe(false);

    expect(imports({ tintListRowsByTag: true })).toBe(true);
    expect(settings().tintListRowsByTag).toBe(false);
    expect(settings().explicitSettings).not.toContain('tintListRowsByTag');

    expect(imports({ tintListRowsByTag: true, explicitSettings: ['tintListRowsByTag'] })).toBe(true);
    expect(settings().tintListRowsByTag).toBe(true);
  });
});

// Undo send is on by default with 5 seconds; it was off (0) before. Off that
// the user never picked moves to 5, Off they picked stays.
describe('undo send default', () => {
  it('turns on undo send for someone who never chose Off', () => {
    expect(migrate({ sendDelaySeconds: 0, explicitSettings: [] }, 12).sendDelaySeconds).toBe(5);
  });

  it('keeps Off that the user chose', () => {
    const out = migrate({ sendDelaySeconds: 0, explicitSettings: ['sendDelaySeconds'] }, 12);
    expect(out.sendDelaySeconds).toBe(0);
  });

  it('keeps a delay the user chose, 60 seconds included', () => {
    expect(migrate({ sendDelaySeconds: 30, explicitSettings: ['sendDelaySeconds'] }, 12).sendDelaySeconds).toBe(30);
    expect(migrate({ sendDelaySeconds: 60 }, 7).sendDelaySeconds).toBe(60);
  });

  it('does not take Off from before explicitSettings existed as chosen', () => {
    const out = migrate({ sendDelaySeconds: 0 }, 7);
    expect(out.sendDelaySeconds).toBe(5);
    expect(out.explicitSettings).not.toContain('sendDelaySeconds');
  });

  it('turns undo send on in a server copy or export from an older build', () => {
    expect(imports({ sendDelaySeconds: 0, explicitSettings: [] })).toBe(true);
    expect(settings().sendDelaySeconds).toBe(5);

    expect(imports({ sendDelaySeconds: 0, explicitSettings: ['sendDelaySeconds'] })).toBe(true);
    expect(settings().sendDelaySeconds).toBe(0);
  });

  it('offers Off, 5, 10 and 30 seconds, and 60 only to someone who has it', () => {
    expect(undoSendOptions(5)).toEqual([0, 5, 10, 30]);
    expect(undoSendOptions(60)).toEqual([0, 5, 10, 30, 60]);
  });
});

// Attachments always show under the header now: the Attachment position
// setting is gone, and a value an older build stored must not linger
// (locally, in an import or in the synced copy on the server).
describe('the removed attachment position', () => {
  it('does not count a position from before explicit settings as chosen', () => {
    const migrated = migrate({ attachmentPosition: 'below-message' }, 7);
    expect(migrated).not.toHaveProperty('attachmentPosition');
    expect(migrated.explicitSettings).not.toContain('attachmentPosition');
  });

  it('forgets a position saved in this browser by the last build when the page loads', async () => {
    storeLocally({ attachmentPosition: 'below-message', mailAttachmentAction: 'download', explicitSettings: ['attachmentPosition', 'mailAttachmentAction'] }, 14);
    await useSettingsStore.persist.rehydrate();
    const state = settings() as unknown as Record<string, unknown>;
    expect(state.mailAttachmentAction).toBe('download');
    expect(state).not.toHaveProperty('attachmentPosition');
    expect(state.explicitSettings).not.toContain('attachmentPosition');
    expect(localStorage.getItem('settings-storage')).not.toContain('attachmentPosition');
  });

  it('ignores a position in settings synced from an older build', () => {
    expect(imports({ attachmentPosition: 'below-message', mailAttachmentAction: 'download', explicitSettings: ['attachmentPosition', 'mailAttachmentAction'] })).toBe(true);
    const state = settings() as unknown as Record<string, unknown>;
    expect(state).not.toHaveProperty('attachmentPosition');
    expect(state.mailAttachmentAction).toBe('download');
    expect(state.explicitSettings).not.toContain('attachmentPosition');
  });
});

describe('settings that are gone', () => {
  // Plain wording is the only wording now (settings-15); drafts save 2 s
  // after the last change, so the autosave interval was never read.
  it('are dropped from stored settings', () => {
    const migrated = migrate({ plainLanguage: true, autoSaveDraftInterval: 60000, sendDelaySeconds: 0 }, 11);
    expect(migrated).not.toHaveProperty('plainLanguage');
    expect(migrated).not.toHaveProperty('autoSaveDraftInterval');
  });
});

// Upgrades start at 1.10.0, which stored version 7. A copy left by an older
// build starts over from the defaults instead of being converted, and the
// app still starts.
describe('settings stored before 1.10.0', () => {
  it('a copy from version 6 starts from the defaults, without throwing', async () => {
    storeLocally({
      listDensity: 'compact',
      density: 'compact',
      protocolMailtoOpenMode: 'active-session',
      allMailFolderIds: ['inbox'],
      preferredIdentityIds: ['id-1'],
      enableAllMailView: true,
      sendDelaySeconds: 30,
      showPreview: false,
    }, 6);

    await expect(useSettingsStore.persist.rehydrate()).resolves.not.toThrow();

    const state = settings() as unknown as Record<string, unknown>;
    expect(state.density).toBe(DEFAULT_SETTINGS.density);
    expect(state.showPreview).toBe(DEFAULT_SETTINGS.showPreview);
    expect(state.sendDelaySeconds).toBe(DEFAULT_SETTINGS.sendDelaySeconds);
    expect(state.allMailFolderIds).toEqual({});
    expect(state.preferredIdentityIds).toEqual({});
    expect(state).not.toHaveProperty('listDensity');
    expect(state).not.toHaveProperty('protocolMailtoOpenMode');
    expect(state).not.toHaveProperty('enableAllMailView');
  });

  it('a copy from version 7 (1.10.0) keeps what the user set', async () => {
    storeLocally({ density: 'compact', showPreview: false, allMailFolderIds: { a: ['inbox'] }, preferredIdentityIds: { a: 'id-1' } }, 7);

    await useSettingsStore.persist.rehydrate();

    const state = settings();
    expect(state.density).toBe('compact');
    expect(state.showPreview).toBe(false);
    expect(state.allMailFolderIds).toEqual({ a: ['inbox'] });
    expect(state.preferredIdentityIds).toEqual({ a: 'id-1' });
  });

  it('a malformed folder or identity map from version 7 on becomes an empty map', () => {
    const out = migrate({ allMailFolderIds: ['inbox'], preferredIdentityIds: 'id-1' }, 7);
    expect(out.allMailFolderIds).toEqual({});
    expect(out.preferredIdentityIds).toEqual({});
  });
});
