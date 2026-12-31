/**
 * Tags kept in an account: the shared tags of a group account, whose names
 * and colors every member of a shared mailbox sees, and the tags of a login's
 * own account. Both are in the metadata of the account's Inbox (namespace
 * `org.bulwarkmail.tags`, lib/jmap/bulwark-metadata.ts).
 *
 * Keywords in a group account are the same for every member
 * (local-data/org-features-facts.md §1), so `$label:urgent` on a team
 * message is the team's tag, not one member's. A personal definition only
 * names it for the member who made it; the shared definitions name it for
 * everyone.
 *
 * Stored as a map by tag id, `{ "tags": { "<id>": { "label", "color", ... } } }`,
 * so a change patches one tag (`metadata/org.bulwarkmail.tags/tags/<id>`)
 * and two members adding different tags at the same time both keep theirs.
 * Fields this version doesn't know are kept. Earlier shapes (`{ "list": [...] }`
 * or a bare array) are read, and converted once by the first save.
 *
 * A login's own tags have more (stores/own-tags.ts): each entry's `position`,
 * a number, since people sort them by hand; next to `tags` a map `deleted` of
 * the ids that were deleted, with the time in seconds, so a browser that still
 * has such a tag doesn't bring it back; and `made`, the time in seconds, on a
 * tag that was made again after it was deleted, so a late delete doesn't take it.
 *
 * Pure functions only.
 */

import {
  FALLBACK_KEYWORD_COLOR,
  KEYWORD_PALETTE,
  type KeywordDefinition,
  type KeywordVisibility,
} from '@/stores/settings-keywords';
import { findUnrecognizedKeywords } from './keyword-discovery';
import { MAX_KEYWORD_ID_LENGTH, MAX_KEYWORD_LABEL_LENGTH } from './keyword-nesting';
import { MAX_METADATA_ENTRY_BYTES, MetadataTooLargeError, metadataValueBytes } from './jmap/bulwark-metadata';
import { isRecord } from '@/lib/is-record';

/** The metadata key (namespace `org.bulwarkmail.tags`). */
export const SHARED_TAGS_KEY = 'tags';

/** Longest name a shared tag keeps, as in the personal tag editor. */
export const MAX_SHARED_TAG_LABEL = 30;

const VISIBILITIES: readonly KeywordVisibility[] = ['show', 'hide', 'unread'];

/**
 * Characters RFC 8621 keywords can't hold (and whitespace), so a tag id
 * from the server that could never be on a message is dropped.
 */
const BAD_ID_CHARS = /[\s(){\]%*"\\]/;

/** Whether a tag id from the server can be a keyword (no control characters either). */
function isKeywordSafe(id: string): boolean {
  if (!id || id.length > MAX_KEYWORD_ID_LENGTH || BAD_ID_CHARS.test(id)) return false;
  for (let i = 0; i < id.length; i++) {
    const code = id.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/** What the server holds, as read. */
export interface StoredSharedTags {
  /** The raw entry of each tag by id, unknown fields included. */
  entries: Record<string, Record<string, unknown>>;
  /** Other values of the namespace next to `tags`, kept as they are. */
  extra: Record<string, unknown>;
  /** The map shape is on the server, so changes can patch one tag. */
  patchable: boolean;
}

export const EMPTY_SHARED_TAGS: StoredSharedTags = { entries: {}, extra: {}, patchable: false };
/** A login's own tags before there are any. */
export const NO_OWN_TAGS: StoredSharedTags = { entries: {}, extra: { deleted: {} }, patchable: false };

/**
 * Reads the namespace value: the map shape, or the earlier `{ list }` and
 * bare-array shapes (converted to entries; `patchable` stays false so the
 * first save writes the map shape).
 */
export function readSharedTags(value: unknown): StoredSharedTags {
  if (isRecord(value) && isRecord(value.tags)) {
    const entries: Record<string, Record<string, unknown>> = {};
    for (const [id, entry] of Object.entries(value.tags)) {
      if (isKeywordSafe(id) && isRecord(entry)) entries[id] = entry;
    }
    const { tags: _tags, ...extra } = value;
    void _tags;
    return { entries, extra, patchable: true };
  }
  const items = Array.isArray(value) ? value : isRecord(value) && Array.isArray(value.list) ? value.list : [];
  const entries: Record<string, Record<string, unknown>> = {};
  const seen = new Set<string>();
  for (const item of items) {
    if (!isRecord(item) || typeof item.id !== 'string') continue;
    const id = item.id.trim();
    if (!isKeywordSafe(id) || seen.has(id.toLowerCase())) continue;
    seen.add(id.toLowerCase());
    const { id: _id, ...rest } = item;
    void _id;
    entries[id] = rest;
  }
  return { entries, extra: {}, patchable: false };
}

/**
 * A stored color this version can draw: a palette key, or `#` and six hex
 * digits (any case, returned lowercase). Null for anything else.
 */
export function knownSharedTagColor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (KEYWORD_PALETTE[value]) return value;
  return /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : null;
}

/**
 * One tag as the app shows it. A palette key or a `#rrggbb` color is kept
 * (lowercased); any other color shows grey but stays stored.
 */
function definitionOf(id: string, entry: Record<string, unknown>, maxLabel = MAX_SHARED_TAG_LABEL): KeywordDefinition {
  const label = typeof entry.label === 'string' ? entry.label.trim().slice(0, maxLabel) : '';
  const color = knownSharedTagColor(entry.color) ?? FALLBACK_KEYWORD_COLOR;
  const definition: KeywordDefinition = { id, label: label || id, color };
  if (typeof entry.visibility === 'string' && (VISIBILITIES as readonly string[]).includes(entry.visibility)) {
    definition.visibility = entry.visibility as KeywordVisibility;
  }
  return definition;
}

/** The shared definitions, by name (a map has no order of its own). */
export function sharedDefinitions(stored: StoredSharedTags): KeywordDefinition[] {
  return Object.entries(stored.entries)
    .map(([id, entry]) => definitionOf(id, entry))
    .sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}

const positionOf = (entry: Record<string, unknown>): number | undefined =>
  (typeof entry.position === 'number' && Number.isFinite(entry.position) ? entry.position : undefined);

/** A login's own definitions in the order the person gave them; tags without a position come last, by name. */
export function ownDefinitions(stored: StoredSharedTags): KeywordDefinition[] {
  return Object.entries(stored.entries)
    .map(([id, entry]) => {
      const tag = definitionOf(id, entry, MAX_KEYWORD_LABEL_LENGTH);
      if (typeof entry.addedBy === 'string') tag.addedBy = entry.addedBy;
      return { tag, position: positionOf(entry) ?? Infinity };
    })
    .sort((a, b) => (a.position === b.position ? 0 : a.position - b.position)
      || a.tag.label.localeCompare(b.tag.label) || a.tag.id.localeCompare(b.tag.id))
    .map(({ tag }) => tag);
}

/** The fields of an entry a change can set. */
export type SharedTagValue = Partial<Omit<KeywordDefinition, 'id'>> & { position?: number };

/**
 * One change: the fields a tag gets; null deletes the tag. Other fields of
 * the entry are kept.
 */
export interface SharedTagChange {
  id: string;
  value: SharedTagValue | null;
  /**
   * Only for a tag that is there, field by field: two browsers can change
   * different things of it, and a tag deleted meanwhile stays deleted.
   */
  edit?: true;
  /** When the change of a login's own tag was made, in seconds. */
  at?: number;
  /** Names a waiting change of a login's own tags in every tab; later ones sort behind. */
  key?: string;
}

/** The id under which `id` is stored, in any case, or `id` itself. */
function storedId(entries: Record<string, unknown>, id: string): string {
  const folded = id.toLowerCase();
  return Object.keys(entries).find((key) => key.toLowerCase() === folded) ?? id;
}

const secondsIn = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

const deletedMap = (stored: StoredSharedTags): Record<string, unknown> => (isRecord(stored.extra.deleted) ? stored.extra.deleted : {});

/** Whether the tag was deleted from the login's own tags. */
export function wasTagDeleted(stored: StoredSharedTags, id: string): boolean {
  return Object.hasOwn(deletedMap(stored), id.toLowerCase());
}

/** The stored tags with the changes applied, nothing else touched. */
export function applySharedTagChanges(stored: StoredSharedTags, changes: SharedTagChange[]): StoredSharedTags {
  const entries = { ...stored.entries };
  const deleted = { ...deletedMap(stored) };
  let deletedChanged = false;
  for (const change of changes) {
    const id = storedId(entries, change.id);
    const folded = change.id.toLowerCase();
    if (change.value === null) {
      delete entries[id];
      if (change.at !== undefined) {
        deleted[folded] = Math.max(change.at, secondsIn(deleted[folded]));
        deletedChanged = true;
      }
      continue;
    }
    if (change.edit && !Object.hasOwn(entries, id)) continue;
    const fields = Object.fromEntries(Object.entries(change.value).filter(([, value]) => value !== undefined));
    const wasDeleted = Object.hasOwn(deleted, folded);
    entries[id] = { ...(entries[id] ?? {}), ...fields, ...(wasDeleted && change.at !== undefined ? { made: change.at } : {}) };
    if (wasDeleted) {
      delete deleted[folded];
      deletedChanged = true;
    }
  }
  return { ...stored, entries, extra: deletedChanged ? { ...stored.extra, deleted } : stored.extra };
}

/**
 * Which waiting changes of a login's own tags still hold against what the
 * server has now. A change can be late (no connection, a locked app) or be
 * there already (the answer to it was lost): a tag that is there isn't written
 * over by the one that wanted to make it, and neither a tag deleted later nor
 * one made again later is undone.
 */
export function settleChanges(stored: StoredSharedTags, changes: SharedTagChange[]): { left: SharedTagChange[]; gone: SharedTagChange[] } {
  // A tag made again here that arrived: what led up to it did, too.
  const arrived = new Map<string, number>();
  changes.forEach((change, i) => {
    if (!change.value || change.edit || change.at === undefined) return;
    if (stored.entries[storedId(stored.entries, change.id)]?.made === change.at) arrived.set(change.id.toLowerCase(), i);
  });
  const left: SharedTagChange[] = [];
  const gone: SharedTagChange[] = [];
  let state = stored;
  changes.forEach((change, i) => {
    const folded = change.id.toLowerCase();
    const entry = state.entries[storedId(state.entries, change.id)];
    const deletedAt = Object.hasOwn(deletedMap(state), folded) ? secondsIn(deletedMap(state)[folded]) : undefined;
    const isDone = i <= (arrived.get(folded) ?? -1)
      || (change.at !== undefined && !change.edit && (change.value === null
        ? (entry ? secondsIn(entry.made) > change.at : deletedAt !== undefined)
        : !!entry || (deletedAt !== undefined && deletedAt > change.at)));
    if (isDone) {
      gone.push(change);
      return;
    }
    left.push(change);
    state = applySharedTagChanges(state, [change]);
  });
  return { left, gone };
}

/**
 * Changes made to the list `from`, for a list `to` that lacks some of its
 * tags: the first change to such a tag makes it there, with the name and color
 * the person saw. A mere new place doesn't.
 */
export function rebaseChanges(changes: SharedTagChange[], from: StoredSharedTags, to: StoredSharedTags): SharedTagChange[] {
  const made = new Set<string>();
  return changes.flatMap((change) => {
    const folded = change.id.toLowerCase();
    if (!change.edit || made.has(folded)) return [change];
    const seen = from.entries[storedId(from.entries, change.id)];
    if (!seen || Object.hasOwn(to.entries, storedId(to.entries, change.id))) return [change];
    if (Object.keys(change.value ?? {}).every((field) => field === 'position')) return [];
    made.add(folded);
    const { edit: _edit, ...rest } = change;
    void _edit;
    return [{ ...rest, value: { ...seen, ...change.value } }];
  });
}

const namespaceOf = (stored: StoredSharedTags) => ({ ...stored.extra, tags: stored.entries });
const fits = (stored: StoredSharedTags) => metadataValueBytes(namespaceOf(stored)) <= MAX_METADATA_ENTRY_BYTES;

/** Lets go of the oldest notes about deleted tags where they take the room the tags need. */
function withRoom(stored: StoredSharedTags): StoredSharedTags {
  let next = stored;
  while (!fits(next)) {
    const deleted = Object.entries(deletedMap(next));
    if (deleted.length === 0) throw new MetadataTooLargeError(`The tags take more than ${MAX_METADATA_ENTRY_BYTES} bytes`);
    const kept = deleted.sort((a, b) => Number(b[1]) - Number(a[1])).slice(0, Math.floor(deleted.length / 2));
    next = { ...next, extra: { ...next.extra, deleted: Object.fromEntries(kept) } };
  }
  return next;
}

/** The members that differ, null for one that is gone. */
function changedMembers(before: Record<string, unknown>, after: Record<string, unknown>): Array<[string, unknown]> {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => before[key] !== after[key])
    .map((key) => [key, after[key] ?? null]);
}

/**
 * The Mailbox/set patches for the changes, and what the server holds after
 * them. On the map shape each changed tag is one patch (an edit one per
 * field) and no other tag is written; on an older shape (or none) the whole
 * namespace is written once in the map shape. Throws MetadataTooLargeError
 * when the result would take more than the 8 KB of one namespace (UTF-8
 * bytes of its JSON).
 */
export function planSharedTagsSave(
  stored: StoredSharedTags,
  changes: SharedTagChange[],
): { patches: Array<{ path: string[]; value: unknown }>; result: StoredSharedTags } {
  const next = withRoom(applySharedTagChanges(stored, changes));
  if (!stored.patchable) {
    return { patches: [{ path: [], value: namespaceOf(next) }], result: { ...next, patchable: true } };
  }
  const patches: Array<{ path: string[]; value: unknown }> = [];
  const whole = new Set(changes.filter((change) => !change.edit).map((change) => change.id.toLowerCase()));
  const spellings = [...new Set([...Object.keys(stored.entries), ...Object.keys(next.entries)])];
  for (const folded of new Set(changes.map((change) => change.id.toLowerCase()))) {
    // A tag deleted and made again can come back in another spelling: both are written.
    const ids = spellings.filter((id) => id.toLowerCase() === folded);
    if (ids.length === 0 && whole.has(folded)) ids.push(changes.find((change) => change.id.toLowerCase() === folded)!.id);
    for (const id of ids) {
      const before = stored.entries[id];
      const after = next.entries[id];
      if (whole.has(folded) || !before) patches.push({ path: ['tags', id], value: after ?? null });
      else if (after) {
        for (const [field, value] of changedMembers(before, after)) patches.push({ path: ['tags', id, field], value });
      }
    }
  }
  if (next.extra.deleted !== stored.extra.deleted) {
    if (isRecord(stored.extra.deleted)) {
      for (const [id, at] of changedMembers(stored.extra.deleted, deletedMap(next))) patches.push({ path: ['deleted', id], value: at });
    } else {
      patches.push({ path: ['deleted'], value: next.extra.deleted });
    }
  }
  return { patches, result: next };
}

/** Between two neighbours, so that a tag moved between them is one patch. */
const POSITION_GAP = 1000;

/** The longest run of these positions that already goes up, as indexes. */
function risingIndexes(positions: Array<number | undefined>): Set<number> {
  const length: number[] = [];
  const previous: number[] = [];
  let best = -1;
  positions.forEach((position, i) => {
    length[i] = position === undefined ? 0 : 1;
    previous[i] = -1;
    if (position === undefined) return;
    for (let j = 0; j < i; j++) {
      const earlier = positions[j];
      if (earlier !== undefined && earlier < position && length[j] + 1 > length[i]) {
        length[i] = length[j] + 1;
        previous[i] = j;
      }
    }
    if (best < 0 || length[i] > length[best]) best = i;
  });
  const kept = new Set<number>();
  for (let i = best; i >= 0; i = previous[i]) kept.add(i);
  return kept;
}

/** The positions that change when the tags get this order: as few as possible. */
export function positionsFor(order: string[], positions: Record<string, number | undefined>): Record<string, number> {
  const have = order.map((id) => positions[id]);
  const kept = risingIndexes(have);
  const changed: Record<string, number> = {};
  for (let start = 0; start < order.length;) {
    if (kept.has(start)) { start++; continue; }
    let end = start;
    while (end < order.length && !kept.has(end)) end++;
    const count = end - start;
    const high = have[end];
    const low = start > 0 ? have[start - 1]! : high !== undefined ? high - (count + 1) * POSITION_GAP : 0;
    const step = high === undefined ? POSITION_GAP : Math.floor((high - low) / (count + 1));
    if (step < 1) {
      // No room left between the neighbours: everything gets a new place.
      return Object.fromEntries(order.map((id, i) => [id, (i + 1) * POSITION_GAP]).filter(([id, at]) => positions[id as string] !== at));
    }
    for (let i = 0; i < count; i++) changed[order[start + i]] = low + step * (i + 1);
    start = end;
  }
  return changed;
}

/** What takes a login's own tags from `stored` to the list `after`. `now` in seconds. */
export function ownTagChanges(stored: StoredSharedTags, after: KeywordDefinition[], now: number): SharedTagChange[] {
  const before = ownDefinitions(stored);
  const old = new Map(before.map((tag) => [tag.id, tag]));
  const kept = new Set(after.map((tag) => tag.id));
  const changes: SharedTagChange[] = before
    .filter((tag) => !kept.has(tag.id))
    // The person sees the tag now, so this is later than whatever made it, also by another device's clock.
    .map((tag) => ({ id: tag.id, value: null, at: Math.max(now, secondsIn(stored.entries[tag.id].made)) }));

  const orderBefore = before.filter((tag) => kept.has(tag.id)).map((tag) => tag.id);
  const sameOrder = after.length === orderBefore.length && after.every((tag, i) => tag.id === orderBefore[i]);
  const positions = sameOrder ? {} : positionsFor(
    after.map((tag) => tag.id),
    Object.fromEntries(orderBefore.map((id) => [id, positionOf(stored.entries[id])])),
  );
  for (const { id, ...fields } of after) {
    const value: Record<string, unknown> = { ...(Object.hasOwn(positions, id) ? { position: positions[id] } : {}) };
    const was = old.get(id) as Record<string, unknown> | undefined;
    for (const [field, wanted] of Object.entries(fields)) if (wanted !== undefined && was?.[field] !== wanted) value[field] = wanted;
    if (!was) changes.push({ id, value, at: Math.max(now, secondsIn(deletedMap(stored)[id.toLowerCase()])) });
    else if (Object.keys(value).length > 0) changes.push({ id, value, edit: true, at: now });
  }
  return changes;
}

/** A browser's list as an account keeps it, not written yet. Ids no message can carry are left out. */
export function storedFromList(tags: KeywordDefinition[]): StoredSharedTags {
  const usable = tags.filter((tag) => isKeywordSafe(tag.id));
  return applySharedTagChanges(NO_OWN_TAGS, ownTagChanges(NO_OWN_TAGS, usable, 0));
}

/**
 * What a group account shows as its tags: the shared definitions, then
 * every tag found on its messages that no definition names, with the name
 * and color keyword discovery proposes for it. A keyword that is on a
 * message is never hidden because nobody defined it.
 */
export function groupAccountTags(
  shared: KeywordDefinition[],
  discovered: Record<string, number>,
  nested: boolean,
): { definitions: KeywordDefinition[]; discoveredIds: string[] } {
  const found = findUnrecognizedKeywords(discovered, shared, nested);
  return {
    definitions: [...shared, ...found.map(({ id, label, color }) => ({ id, label, color }))],
    discoveredIds: found.map((entry) => entry.id),
  };
}
