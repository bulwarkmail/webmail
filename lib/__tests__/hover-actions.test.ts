import { describe, expect, it } from 'vitest';
import { ALL_HOVER_ACTIONS, type HoverEntry } from '@/stores/settings-state';
import {
  hoverBarOrder, hoverEntriesFrom, isHoverAction, pluginActionKey, pluginHoverEntry,
  settingForPlugins, settingFromPlugin, withPlacesKept, withoutPluginEntries,
} from '../hover-actions';

// The order of a message row's hover buttons (#2136): the app's actions, the
// team mailbox buttons and each plugin button, as one list in the setting.

describe('hoverBarOrder', () => {
  it('shows the placed buttons where the user put them, then the others in their default order', () => {
    expect(hoverBarOrder(['plugin:p:later', 'delete', 'team', 'star'], ['team', 'plugin:q:todo', 'plugin:p:later']))
      .toEqual(['plugin:p:later', 'delete', 'team', 'star', 'plugin:q:todo']);
    // Nothing placed yet: the team buttons, then the plugins', after the app's.
    expect(hoverBarOrder(['delete'], ['team', 'plugin:p:later'])).toEqual(['delete', 'team', 'plugin:p:later']);
  });

  it("leaves no gap for a button that isn't there, and keeps the app's actions", () => {
    // A plugin turned off, an account without team mailboxes.
    expect(hoverBarOrder(['plugin:gone:x', 'team', 'delete', 'star'], [])).toEqual(['delete', 'star']);
  });
});

describe('withPlacesKept', () => {
  it('keeps the places a reorder did not show, after the entry each followed', () => {
    // The settings page listed delete and star (the plugin is off, no team
    // mailbox here), and the user moved star up.
    const listed = new Set<HoverEntry>(['delete', 'star']);
    expect(withPlacesKept(['star', 'delete'], ['plugin:gone:x', 'delete', 'team', 'star'], (entry) => listed.has(entry)))
      .toEqual(['plugin:gone:x', 'star', 'delete', 'team']);
  });

  it('drops a covered entry the new list leaves out', () => {
    expect(withPlacesKept(['star'], ['delete', 'plugin:p:later', 'star'], isHoverAction)).toEqual(['plugin:p:later', 'star']);
  });
});

describe('isHoverAction', () => {
  it("knows each of the app's actions (a copy, so the module stays free of stores)", () => {
    expect(ALL_HOVER_ACTIONS.filter((action) => !isHoverAction(action.id))).toEqual([]);
    expect(['team', 'plugin:p:later', 'forward', 7].filter(isHoverAction)).toEqual([]);
  });
});

describe('hoverEntriesFrom', () => {
  it('keeps what this build can place, each once, and refuses what is not a list', () => {
    expect(hoverEntriesFrom(['delete', 'team', 'plugin:p:later', 'delete', 'forward', 'plugin:p', 'plugin:a:b:c', 'plugin:p:has space', 7, null]))
      .toEqual(['delete', 'team', 'plugin:p:later']);
    expect(hoverEntriesFrom('delete')).toBeNull();
    expect(hoverEntriesFrom(Array.from({ length: 150 }, (_, i) => `plugin:p:a${i}`))).toHaveLength(100);
  });
});

describe('what plugins see and set', () => {
  it("shows a plugin the app's actions alone, and other settings as they are", () => {
    expect(settingForPlugins('hoverActions', ['plugin:p:later', 'delete', 'team'])).toEqual(['delete']);
    expect(settingForPlugins('attachmentReminderKeywords', ['team'])).toEqual(['team']);
  });

  it("takes a plugin's app actions, with the team and plugin places as the user left them", () => {
    expect(settingFromPlugin('hoverActions', ['star', 'delete'], ['plugin:p:later', 'delete', 'team']))
      .toEqual(['plugin:p:later', 'star', 'delete', 'team']);
    // A plugin places no button, its own or another's.
    expect(settingFromPlugin('hoverActions', ['plugin:q:x', 'delete'], ['delete'])).toEqual(['delete']);
    expect(settingFromPlugin('timeFormat', '12h', '24h')).toBe('12h');
  });
});

describe('a plugin button\'s entry', () => {
  it('is named by its key on the surface, and goes with its plugin alone', () => {
    expect(pluginHoverEntry('p:later')).toBe('plugin:p:later');
    expect(pluginActionKey('plugin:p:later')).toBe('p:later');
    expect(pluginActionKey('team')).toBeNull();
    expect(withoutPluginEntries(['plugin:p:later', 'delete', 'plugin:p2:x', 'team', 'plugin:p:soon'], 'p'))
      .toEqual(['delete', 'plugin:p2:x', 'team']);
  });
});
