import { describe, expect, it } from 'vitest';
import {
  MAX_FAVORITE_FOLDERS,
  MAX_FAVORITE_NAME_LENGTH,
  favoriteFolderIds,
  favoriteFolderName,
  renameFavoriteFolder,
  sanitizeFavoriteFolderNames,
  sanitizeFavoriteFolders,
  swapFavoriteFolders,
  toggleFavoriteFolder,
} from '../favorite-folders';

// #1965: favourite folders, kept per login as the folders' ids in order.

describe('favourite folders', () => {
  it('adds a folder at the end and takes it out again, per login', () => {
    let map = toggleFavoriteFolder({}, 'a@h', 'inbox');
    map = toggleFavoriteFolder(map, 'a@h', 'budget');
    map = toggleFavoriteFolder(map, 'b@h', 'inbox');
    expect(favoriteFolderIds(map, 'a@h')).toEqual(['inbox', 'budget']);
    expect(favoriteFolderIds(map, 'b@h')).toEqual(['inbox']);

    map = toggleFavoriteFolder(map, 'a@h', 'inbox');
    expect(favoriteFolderIds(map, 'a@h')).toEqual(['budget']);
    map = toggleFavoriteFolder(map, 'a@h', 'budget');
    expect(map).toEqual({ 'b@h': ['inbox'] });
  });

  it('swaps two favourites and leaves the map alone for an unknown one', () => {
    const map = { 'a@h': ['x', 'y', 'z'] };
    expect(swapFavoriteFolders(map, 'a@h', 'z', 'y')).toEqual({ 'a@h': ['x', 'z', 'y'] });
    expect(swapFavoriteFolders(map, 'a@h', 'x', 'nope')).toBe(map);
  });

  it('stops adding at the limit', () => {
    const full = { 'a@h': Array.from({ length: MAX_FAVORITE_FOLDERS }, (_, i) => `f${i}`) };
    expect(toggleFavoriteFolder(full, 'a@h', 'one-more')).toBe(full);
  });

  it('keeps only lists of ids from what it is given', () => {
    expect(sanitizeFavoriteFolders(['x'])).toEqual({});
    expect(sanitizeFavoriteFolders({
      'a@h': ['x', 'x', 7, '', 'y'],
      'b@h': 'x',
      'c@h': [],
    })).toEqual({ 'a@h': ['x', 'y'] });
  });
});

describe('favourite folder names', () => {
  const login = 'user@mail.example';

  it('shows the folder name until the favourite gets its own', () => {
    expect(favoriteFolderName({}, login, 'inbox-1')).toBeUndefined();
    expect(favoriteFolderName(undefined, login, 'inbox-1')).toBeUndefined();
    expect(favoriteFolderName({ [login]: { 'inbox-1': 'Info' } }, null, 'inbox-1')).toBeUndefined();
    expect(favoriteFolderName({ [login]: { 'inbox-1': 'Info' } }, login, 'inbox-1')).toBe('Info');
  });

  it('renames, trims and cuts long names', () => {
    const named = renameFavoriteFolder({}, login, 'inbox-1', '  Info  ');
    expect(named).toEqual({ [login]: { 'inbox-1': 'Info' } });
    const long = renameFavoriteFolder({}, login, 'inbox-1', 'x'.repeat(200));
    expect(long[login]['inbox-1']).toHaveLength(MAX_FAVORITE_NAME_LENGTH);
  });

  it('an empty name gives the folder name back and drops empty logins', () => {
    const named = renameFavoriteFolder({}, login, 'inbox-1', 'Info');
    expect(renameFavoriteFolder(named, login, 'inbox-1', '   ')).toEqual({});
    const two = renameFavoriteFolder(named, login, 'sent-1', 'Out');
    expect(renameFavoriteFolder(two, login, 'inbox-1', '')).toEqual({ [login]: { 'sent-1': 'Out' } });
  });

  it('keeps other logins apart and does not change the map it was given', () => {
    const named = { [login]: { 'inbox-1': 'Info' } };
    const other = renameFavoriteFolder(named, 'other@mail.example', 'inbox-1', 'Work');
    expect(other).toEqual({ [login]: { 'inbox-1': 'Info' }, 'other@mail.example': { 'inbox-1': 'Work' } });
    expect(named).toEqual({ [login]: { 'inbox-1': 'Info' } });
  });

  it('sanitizes what came from sync, an import or storage', () => {
    expect(sanitizeFavoriteFolderNames(null)).toEqual({});
    expect(sanitizeFavoriteFolderNames([])).toEqual({});
    expect(sanitizeFavoriteFolderNames({
      [login]: { 'inbox-1': ' Info ', 'empty': '  ', 'num': 5, '': 'x' },
      broken: ['inbox-1'],
      ['x'.repeat(400)]: { a: 'b' },
    })).toEqual({ [login]: { 'inbox-1': 'Info' } });
    const many = Object.fromEntries(Array.from({ length: MAX_FAVORITE_FOLDERS + 10 }, (_, i) => [`id-${i}`, `n${i}`]));
    expect(Object.keys(sanitizeFavoriteFolderNames({ [login]: many })[login])).toHaveLength(MAX_FAVORITE_FOLDERS);
  });
});
