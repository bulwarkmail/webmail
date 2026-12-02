import { describe, expect, it } from 'vitest';
import {
  MAX_FAVORITE_FOLDERS,
  favoriteFolderIds,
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
