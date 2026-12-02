import { beforeEach, describe, expect, it } from 'vitest';
import { useSettingsStore } from '../settings-store';

// #1965: favourite folders are kept per login and go with the synced settings.
describe('settings-store favoriteFolders', () => {
  beforeEach(() => {
    useSettingsStore.setState({ favoriteFolders: { 'a@h': ['budget', 'inbox'] } });
  });

  it('is synced', () => {
    const exported = JSON.parse(useSettingsStore.getState().exportSettings());
    expect(exported.favoriteFolders).toEqual({ 'a@h': ['budget', 'inbox'] });
  });

  it("a server load only takes that login's entry", () => {
    useSettingsStore.getState().importSettings(
      JSON.stringify({ favoriteFolders: { 'a@h': ['stale'], 'b@h': ['team-1'] } }),
      { serverAccountId: 'b@h' },
    );
    expect(useSettingsStore.getState().favoriteFolders).toEqual({ 'a@h': ['budget', 'inbox'], 'b@h': ['team-1'] });
  });

  it('drops what is not a list of folder ids', () => {
    useSettingsStore.getState().importSettings(JSON.stringify({ favoriteFolders: ['x'] }));
    expect(useSettingsStore.getState().favoriteFolders).toEqual({ 'a@h': ['budget', 'inbox'] });

    useSettingsStore.getState().importSettings(JSON.stringify({ favoriteFolders: { 'a@h': ['x', 5, 'x'] } }));
    expect(useSettingsStore.getState().favoriteFolders).toEqual({ 'a@h': ['x'] });
  });
});
