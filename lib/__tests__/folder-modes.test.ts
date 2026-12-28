import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_FOLDER_MODES, noteOpenedFolder, readRecentFolders, RECENT_FOLDERS, recentFolderKey, toggleFolderMode } from '../folder-modes';
import { readThemeLayout } from '../theme-layout';

describe('folder modes', () => {
  beforeEach(() => localStorage.clear());

  it('switches one on or off and keeps the last one', () => {
    expect(toggleFolderMode(DEFAULT_FOLDER_MODES, 'unread')).toEqual(['all', 'unified', 'unread', 'favorites', 'tags']);
    expect(toggleFolderMode(['all', 'tags'], 'all')).toEqual(['tags']);
    expect(toggleFolderMode(['tags'], 'tags')).toEqual(['tags']);
  });

  it.each([[['all', 'recent']], [null]])('a theme may set %j', (folderModes) => {
    expect(readThemeLayout({ folderModes }).layout).toEqual({ folderModes });
  });

  it.each([[[]], [['all', 'all']], [['all', 'secret']], ['all']])('and not %j', (folderModes) => {
    expect(readThemeLayout({ folderModes }).layout).toBeUndefined();
  });

  it('keeps the folders opened last, each once, per login', () => {
    for (let i = 0; i < RECENT_FOLDERS + 3; i++) noteOpenedFolder('a', `f${i}`);
    noteOpenedFolder('b', 'f5');
    noteOpenedFolder('a', 'f5');
    const recent = readRecentFolders();
    expect(recent).toHaveLength(RECENT_FOLDERS);
    expect(recent.slice(0, 3)).toEqual([recentFolderKey('a', 'f5'), recentFolderKey('b', 'f5'), recentFolderKey('a', 'f17')]);
  });
});
