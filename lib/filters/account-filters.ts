import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { FilterRule } from '@/lib/jmap/sieve-types';
import type { SieveCapabilities, SieveScript } from '@/lib/jmap/core/sieve';
import { pickFiltersScript } from '@/lib/filters/pick-script';
import type { ParseResult } from '@/lib/sieve/parser';
import { includedNames, scriptActions } from '@/lib/sieve/script-actions';
import {
  FILTERS_SCRIPT_NAME, findServerVacationScript, generateScript, isManagedScriptName, isServerVacationScript,
  VACATION_SCRIPT_NAME,
} from '@/lib/sieve/generator';
import { filterHooks } from '@/lib/plugin-hooks';
import { dropReplacedSections } from '@/lib/filters/plugin-section-owners';
import { dropPluginSections, extractPluginSections, pluginSectionIds } from '@/lib/sieve/plugin-sections';
import type { FilterRuleView } from '@/lib/plugin-types';

/**
 * One account's filters script, read and written against an explicit
 * (client, accountId) pair.
 *
 * The filter store keeps a single account's rules for the Settings panel. A
 * rule made from a message belongs to that message's account, which can be
 * another login or another Sieve account, so it must never go through the
 * store's state: that would upload one account's rules into another's script.
 */

/** The account's filters as the server has them right now. */
export interface AccountFilters {
  accountId: string;
  /** The script Bulwark writes (see pickFiltersScript). */
  script: SieveScript | null;
  /** Nothing tells whether that is the script that ran: it must not be switched on. */
  unsure: boolean;
  /** The script's content, byte for byte ('' when there is no script). */
  content: string;
  parsed: ParseResult;
  /** The script that is active now, which may be the vacation script, or none. */
  activeScriptId: string | null;
  /** The server's own vacation script is the active one (see KnownScript). */
  vacationActive: boolean;
  includeVacation: boolean;
  /** The vacation script the filters include when written (see vacationScriptToInclude). */
  vacationScriptName: string;
  /** That include is written for every sender, the audience waits (see isVacationAudienceIdle). */
  vacationAudienceIdle: boolean;
  capabilities: SieveCapabilities | null;
}

/** The script was edited by hand and the builder cannot read it back. */
export class OpaqueFiltersError extends Error {
  constructor() {
    super('The filters script was edited by hand');
    this.name = 'OpaqueFiltersError';
  }
}

/** No script is on, and nothing tells which of several ran (see pickFiltersScript): writing one would switch it on. */
export class UnsureFiltersError extends Error {
  constructor() {
    super('None of the filter scripts is on. Pick one under Settings > Filters.');
    this.name = 'UnsureFiltersError';
  }
}

/** The script changed since it was read, or after the write that is being undone; nothing was written. */
export class FiltersChangedError extends Error {
  constructor() {
    super('The filters script changed since');
    this.name = 'FiltersChangedError';
  }
}

/** A plugin stopped the save through onBeforeFiltersSave; nothing was written. */
export class FiltersSaveVetoedError extends Error {
  constructor() {
    super('A plugin stopped saving the filters');
    this.name = 'FiltersSaveVetoedError';
  }
}

/**
 * The filters to save were never read from the server, or not to the end:
 * writing them would replace the script there with what is missing here.
 * Nothing was written.
 */
export class FiltersNotLoadedError extends Error {
  /** A read is running; the save can be tried again once it is done. */
  readonly stillReading: boolean;
  constructor(options: { stillReading?: boolean; cause?: unknown } = {}) {
    super(options.stillReading
      ? 'The filters are still being read from the server, so nothing was changed. Try again in a moment.'
      : 'The filters could not be read from the server, so nothing was changed. Try again later.',
    { cause: options.cause });
    this.name = 'FiltersNotLoadedError';
    this.stillReading = options.stillReading ?? false;
  }
}

/**
 * A filter rule as plugins see it. Only what the rule matches and does: the
 * raw Sieve block of a rule written elsewhere is left out, since it can hold
 * anything a hand-edited script holds.
 */
export function filterRuleToView(rule: FilterRule): FilterRuleView {
  return {
    id: rule.id,
    name: rule.name,
    isActive: rule.enabled,
    conditions: rule.conditions.map((c) => ({
      field: c.field,
      comparator: c.comparator,
      value: Array.isArray(c.value) ? [...c.value] : c.value,
      ...(c.headerName ? { headerName: c.headerName } : {}),
    })),
    actions: rule.actions.map((a) => ({
      type: a.type,
      ...(a.value !== undefined ? { value: a.value } : {}),
      ...(a.mailboxId ? { mailboxId: a.mailboxId } : {}),
      ...(a.keepCopy !== undefined ? { keepCopy: a.keepCopy } : {}),
    })),
  };
}

/** Asks onBeforeFiltersSave; throws FiltersSaveVetoedError when a plugin says no. */
export async function assertFiltersSaveAllowed(rules: FilterRule[]): Promise<void> {
  if (filterHooks.onBeforeFiltersSave.size === 0) return;
  if (!(await filterHooks.onBeforeFiltersSave.intercept({ rules: rules.map(filterRuleToView) }))) {
    throw new FiltersSaveVetoedError();
  }
}

/** Writes that plugins are hearing about right now, by the plugin whose onFiltersLoaded runs. */
const heardWrites = new Set<{ pluginId: string; client: IJMAPClient; accountId: string; write: Promise<unknown> }>();

/**
 * Runs `write` for filters read just now: plugins hear of them as they were
 * read (onFiltersLoaded), then are asked about `rules`. A plugin may hold its
 * own write back until it knows what is there. Nobody waits for the first:
 * a handler that regenerates the script would wait for this very write.
 */
export function writeReadFilters<T>(
  client: IJMAPClient,
  { accountId, parsed }: Pick<AccountFilters, 'accountId' | 'parsed'>,
  rules: FilterRule[],
  write: () => Promise<T>,
): Promise<T> {
  // Starts once every plugin has been told, below.
  const running = Promise.resolve().then(async () => {
    await assertFiltersSaveAllowed(rules);
    return write();
  });
  const loaded = (parsed.isOpaque ? [] : parsed.rules).map(filterRuleToView);
  for (const pluginId of filterHooks.onFiltersLoaded.pluginIds()) {
    const heard = { pluginId, client, accountId, write: running };
    heardWrites.add(heard);
    void filterHooks.onFiltersLoaded.emitTo(pluginId, loaded).finally(() => heardWrites.delete(heard));
  }
  return running;
}

export function supportsInclude(capabilities: SieveCapabilities | null): boolean {
  return capabilities?.sieveExtensions?.includes('include') ?? false;
}

/**
 * The vacation script the filters script includes when it is written: the
 * active one it takes over from; else the one it includes now, so a save of
 * the rules leaves the auto-reply as it is, unless the server has its own
 * under another name (Stalwart's move to 1.x renames "vacation" to
 * "managed", and an include of the old name finds nothing); else the
 * server's own (see findServerVacationScript).
 */
export function vacationScriptToInclude(
  scripts: readonly SieveScript[],
  parsed?: Pick<ParseResult, 'includeVacation' | 'vacationScriptName'>,
): string {
  const active = scripts.find(s => s.isActive && isServerVacationScript(s.name));
  if (active) return active.name;
  const server = findServerVacationScript(scripts);
  if (parsed?.includeVacation) {
    const named = parsed.vacationScriptName ?? VACATION_SCRIPT_NAME;
    if (!server || scripts.some(s => s.name === named)) return named;
  }
  return server?.name ?? VACATION_SCRIPT_NAME;
}

/**
 * Whether the server says the auto-reply is off. Not known counts as on:
 * that keeps an auto-reply for some senders to those senders.
 */
export async function autoReplyIsOff(
  client: IJMAPClient,
  accountId?: string,
  options?: { background?: boolean },
): Promise<boolean> {
  try {
    const response = await client.getVacationResponse(accountId, options);
    return !response.isEnabled;
  } catch {
    return false;
  }
}

/** Whether `content` runs the script the server keeps the auto-reply in. */
export function runsServerReply(content: string): boolean {
  return includedNames(content).some(isServerVacationScript);
}

/** Whether switching to this script stops a reply in the active script or one it includes. */
export async function replyStopsWith(client: IJMAPClient, accountId: string, content: string): Promise<boolean> {
  const scripts = await client.getSieveScripts(accountId, { fresh: true });
  const active = scripts.find(s => s.isActive);
  if (!active) return false;

  // Read only scripts reached by an include. One that is idle may be unreadable.
  const texts = new Map<string, string>();
  let managedOff: Promise<boolean> | undefined;
  const replies = async (source: string, root?: string) => {
    if (scriptActions(source).some(action => action.type === 'reply')) return true;
    const names = new Set(root ? [root] : includedNames(source));
    for (const name of names) {
      const script = scripts.find(s => s.name === name);
      if (!script) continue;
      if (isServerVacationScript(name)) {
        // "managed" can run just the server's own rules.
        if (!isManagedScriptName(name) || !await (managedOff ??= autoReplyIsOff(client, accountId))) return true;
        continue;
      }
      const text = texts.get(name) ?? await client.getSieveScriptContent(script.blobId, accountId);
      texts.set(name, text);
      if (scriptActions(text).some(action => action.type === 'reply')) return true;
      for (const included of includedNames(text)) names.add(included);
    }
    return false;
  };
  return await replies('', active.name) && !await replies(content);
}

/**
 * Whether a save of the rules writes the vacation include for every sender
 * although an audience is stored (GenerateOptions.vacationAudienceIdle), as
 * it stands while the auto-reply is off.
 *
 * Where "managed" runs now, as the active script or included by the active
 * filters script, the server tells whether the auto-reply is on, and the
 * include is written to match: whoever writes it for every sender has the
 * server's word that nobody is answered. In every other case the include is
 * narrowed: a "vacation" script only runs while the auto-reply is on, and of
 * an include that does not run now nothing tells whom it answers once it
 * does.
 */
export async function isVacationAudienceIdle(
  client: IJMAPClient,
  accountId: string,
  scripts: readonly SieveScript[],
  script: SieveScript | null | undefined,
  parsed: Pick<ParseResult, 'vacationAudience' | 'includeVacation' | 'vacationScriptName'>,
  options?: { background?: boolean },
): Promise<boolean> {
  if (!parsed.vacationAudience) return false;
  const active = scripts.find(s => s.isActive);
  if (!active) return false;
  const managedRuns = active.id === script?.id
    ? !!parsed.includeVacation && isManagedScriptName(parsed.vacationScriptName ?? VACATION_SCRIPT_NAME)
    : isManagedScriptName(active.name);
  return managedRuns && autoReplyIsOff(client, accountId, options);
}

// Let plugins graft their managed sections (e.g. an inbox-category
// classifier) into the script before it becomes the active one. Sections a
// running plugin writes again, and those of a removed plugin, come out
// first; the others stay as the script had them (plugin-section-owners.ts).
// A handler returning a non-string is ignored to keep the upload valid.
// `removed` names sections the user took out: a plugin that puts back what
// it finds in the script on the server still sees them there.
export async function applyScriptTransforms(
  content: string, accountId: string | null, removed: readonly string[] = [],
): Promise<string> {
  const base = dropReplacedSections(content);
  const { value: transformed, failed } = await filterHooks.onSieveScriptGenerate.transformOutcome(base, { accountId });
  let out = typeof transformed === 'string' && transformed.trim().length > 0 ? transformed : base;
  // A plugin whose handler threw or timed out put nothing back: its section
  // from before stays (at the end; the script's require line still names
  // what it needs), instead of the rules going with this save.
  if (failed.length > 0) {
    const present = new Set(pluginSectionIds(out));
    const old = extractPluginSections(content).sections.filter((s) => failed.includes(s.id) && !present.has(s.id));
    for (const section of old) out = `${out.trimEnd()}

${section.text.trimEnd()}
`;
  }
  return removed.length > 0 ? dropPluginSections(out, (id) => removed.includes(id)) : out;
}

/** The filters script as it was read or written: null and '' when there is none. */
export interface KnownScript {
  id: string | null;
  isActive: boolean;
  content: string;
  /** The server's own vacation script was the active one, instead of the filters. */
  vacationActive: boolean;
}

/**
 * Whether the account's filters script on the server is still `known`, and
 * the auto-reply still runs or not next to it: a save activates the filters,
 * which switches off a vacation script they don't include. Line ends and what is blank at the end don't count, should a server store them
 * its own way. Throws FiltersNotLoadedError when it cannot be read.
 */
export async function isScriptUnchanged(client: IJMAPClient, accountId: string, known: KnownScript): Promise<boolean> {
  return (await unchangedScript(client, accountId, known)) !== undefined;
}

// A match returns the script (null if none), a mismatch returns undefined.
// Deletion needs the activation state from this same fresh read.
async function unchangedScript(client: IJMAPClient, accountId: string, known: KnownScript): Promise<SieveScript | null | undefined> {
  const plain = (content: string) => content.replace(/\r\n/g, '\n').trimEnd();
  try {
    const allScripts = await client.getSieveScripts(accountId, { fresh: true });
    if (allScripts.some(s => s.isActive && isServerVacationScript(s.name)) !== known.vacationActive) return undefined;
    const scripts = allScripts.filter(s => !isServerVacationScript(s.name));
    // Still there under its id, and no other script made the active one.
    const active = scripts.find(s => s.isActive);
    const script = active ?? scripts.find(s => s.id === known.id) ?? scripts[0];
    if ((script?.id ?? null) !== known.id || !!script?.isActive !== known.isActive) return undefined;
    if (script && plain(await client.getSieveScriptContent(script.blobId, accountId)) !== plain(known.content)) return undefined;
    return script ?? null;
  } catch (cause) {
    throw new FiltersNotLoadedError({ cause });
  }
}

export async function readAccountFilters(client: IJMAPClient, accountId: string): Promise<AccountFilters> {
  const capabilities = client.getSieveCapabilities(accountId);
  // Every caller may write by it, so not the list another read brought a moment ago.
  const allScripts = await client.getSieveScripts(accountId, { fresh: true });
  // The server's vacation script ("vacation", on Stalwart 1.2 "managed",
  // RFC 9661 §4) can only be changed through VacationResponse/set.
  // Writing activates the filters script, which switches off an active
  // server vacation script. Include it instead so both keep working.
  const vacationActive = allScripts.some(s => s.isActive && isServerVacationScript(s.name));
  const includesActive = vacationActive && supportsInclude(capabilities);
  const { script, content, parsed, unsure } =
    await pickFiltersScript(allScripts, (s) => client.getSieveScriptContent(s.blobId, accountId));
  const activeScriptId = allScripts.find(s => s.isActive)?.id ?? null;

  if (!script) {
    return {
      accountId,
      script: null,
      unsure,
      content,
      parsed,
      activeScriptId,
      vacationActive,
      includeVacation: includesActive,
      vacationScriptName: vacationScriptToInclude(allScripts),
      vacationAudienceIdle: false,
      capabilities,
    };
  }

  return {
    accountId,
    script,
    unsure,
    content,
    parsed,
    activeScriptId,
    vacationActive,
    includeVacation: !parsed.isOpaque && (!!parsed.includeVacation || includesActive),
    vacationScriptName: vacationScriptToInclude(allScripts, parsed),
    vacationAudienceIdle: await isVacationAudienceIdle(client, accountId, allScripts, script, parsed),
    capabilities,
  };
}

/** The script for `rules`, keeping the account's vacation, its forwarding and external requires. */
export function renderFiltersScript(
  rules: FilterRule[],
  filters: Pick<AccountFilters, 'parsed' | 'includeVacation' | 'capabilities'>
    & Partial<Pick<AccountFilters, 'vacationScriptName' | 'vacationAudienceIdle'>>,
): string {
  return generateScript(rules, filters.parsed.vacation, {
    externalRequires: filters.parsed.externalRequires,
    includeVacation: filters.includeVacation,
    vacationScriptName: filters.vacationScriptName,
    vacationForward: filters.parsed.vacationForward,
    vacationAudience: filters.parsed.vacationAudience,
    vacationAudienceIdle: filters.vacationAudienceIdle,
    extensions: filters.capabilities?.sieveExtensions,
    serverRules: filters.parsed.serverRules,
    pluginSections: filters.parsed.pluginSections,
    comments: filters.parsed.comments,
  });
}

/**
 * Upload `content` as the account's filters script and make it the active
 * one: plugins transform it first, the existing script is updated (or a
 * "filters" script created), and the filter hooks hear about it.
 * `beforeUpload` runs last before the upload and stops it by throwing.
 * `removedSections`: see applyScriptTransforms.
 */
export async function writeFiltersScript(
  client: IJMAPClient,
  accountId: string | null,
  content: string,
  scriptId: string | null,
  beforeUpload?: () => Promise<void>,
  removedSections?: readonly string[],
): Promise<{ scriptId: string; content: string }> {
  const transformed = await applyScriptTransforms(content, accountId, removedSections);
  await beforeUpload?.();
  return uploadFiltersScript(client, accountId, transformed, scriptId);
}

async function uploadFiltersScript(
  client: IJMAPClient,
  accountId: string | null,
  transformed: string,
  scriptId: string | null,
): Promise<{ scriptId: string; content: string }> {
  let id = scriptId;
  if (id) {
    await client.updateSieveScript(id, transformed, true, accountId || undefined);
  } else {
    id = (await client.createSieveScript(FILTERS_SCRIPT_NAME, transformed, true, accountId || undefined)).id;
  }
  void filterHooks.onFiltersSave.emit({ accountId });
  void filterHooks.onSieveScriptChange.emit({ accountId, script: transformed });
  return { scriptId: id, content: transformed };
}

/**
 * Remove the account's filters script. An active script cannot be destroyed
 * (RFC 9661), so it is switched off first, and back on when the server then
 * refuses to delete it. Another active script (the vacation's) stays on.
 */
export async function deleteFiltersScript(client: IJMAPClient, accountId: string, known: KnownScript): Promise<void> {
  await assertFiltersSaveAllowed([]);
  const script = await unchangedScript(client, accountId, known);
  if (!script) throw new FiltersChangedError();
  if (script.isActive) await client.deactivateSieveScript(accountId);
  try {
    await client.deleteSieveScript(script.id, accountId);
  } catch (error) {
    if (script.isActive && !(await client.getSieveScripts(accountId, { fresh: true })).some(s => s.isActive)) {
      await client.activateSieveScript(script.id, accountId);
    }
    throw error;
  }
  void filterHooks.onFiltersSave.emit({ accountId });
  void filterHooks.onSieveScriptChange.emit({ accountId, script: '' });
}

/**
 * Write the account's filters again as the server has them now, so that
 * running plugins put their current sections in. A hand-edited script keeps
 * its text. Resolves false when there was nothing to write, or when nobody
 * knows which script ran. Throws
 * FiltersNotLoadedError when the filters cannot be read and
 * FiltersChangedError when they changed meanwhile, with nothing written.
 *
 * A plugin (`pluginId`) that calls this as it hears of filters about to be
 * written gets that write: it asks for the plugin's section as well. With one
 * of its own, a plugin that regenerates on every load would never end, and
 * could put the script from before that write back.
 */
export async function regenerateAccountFilters(client: IJMAPClient, accountId: string, pluginId: string): Promise<boolean> {
  const heard = [...heardWrites].find(h => h.pluginId === pluginId && h.client === client && h.accountId === accountId);
  if (heard) {
    await heard.write;
    return false;
  }
  const filters = await readAccountFilters(client, accountId).catch((cause: unknown) => {
    throw new FiltersNotLoadedError({ cause });
  });
  if (filters.unsure) return false;
  const { rules, isOpaque } = filters.parsed;
  return writeReadFilters(client, filters, rules, async () => {
    const id = filters.script?.id ?? null;
    const content = await applyScriptTransforms(isOpaque ? filters.content : renderFiltersScript(rules, filters), accountId);
    if (id && content === filters.content && filters.activeScriptId === id) return false;
    const read = { id, isActive: !!filters.script?.isActive, content: filters.content, vacationActive: filters.vacationActive };
    if (!(await isScriptUnchanged(client, accountId, read))) throw new FiltersChangedError();
    await uploadFiltersScript(client, accountId, content, id);
    return true;
  });
}

/** What a write replaced, so it can be put back exactly. */
export interface FiltersChange {
  accountId: string;
  scriptId: string;
  /** The content that was uploaded. */
  written: string;
  previous: {
    /** null when the write created the script. */
    scriptId: string | null;
    content: string;
    activeScriptId: string | null;
  };
}

/**
 * Read the account's script from the server, let `modify` change its rules,
 * and write the result back. The script is read right before the write, so
 * a stale copy (the store's, or one another device has changed since) is
 * never uploaded. `modify` returns null when there is nothing to write.
 * Hand-edited scripts are refused: they are never rewritten from a rule.
 */
export async function updateAccountFilters(
  client: IJMAPClient,
  accountId: string,
  modify: (rules: FilterRule[], filters: AccountFilters) => FilterRule[] | null,
): Promise<FiltersChange | null> {
  const filters = await readAccountFilters(client, accountId);
  if (filters.unsure) throw new UnsureFiltersError();
  if (filters.parsed.isOpaque) throw new OpaqueFiltersError();
  const rules = modify(filters.parsed.rules, filters);
  if (!rules) return null;
  const written = await writeReadFilters(client, filters, rules, () => writeFiltersScript(
    client, accountId, renderFiltersScript(rules, filters), filters.script?.id ?? null,
  ));
  return {
    accountId,
    scriptId: written.scriptId,
    written: written.content,
    previous: {
      scriptId: filters.script?.id ?? null,
      content: filters.content,
      activeScriptId: filters.activeScriptId,
    },
  };
}

/**
 * Undo `change`: the script gets its previous bytes back and whichever
 * script was active before is active again; a script the write created is
 * removed. Refused with FiltersChangedError when the script is no longer
 * what the write left, so a later edit (from here or another device) is not
 * thrown away.
 */
export async function restoreAccountFilters(client: IJMAPClient, change: FiltersChange): Promise<void> {
  const { accountId, scriptId, previous } = change;
  const scripts = await client.getSieveScripts(accountId, { fresh: true });
  const current = scripts.find(s => s.id === scriptId);
  if (!current) throw new FiltersChangedError();
  const content = await client.getSieveScriptContent(current.blobId, accountId);
  if (content !== change.written) throw new FiltersChangedError();

  const restoreActive = async () => {
    if (previous.activeScriptId === scriptId) return;
    if (previous.activeScriptId) await client.activateSieveScript(previous.activeScriptId, accountId);
    else await client.deactivateSieveScript(accountId);
  };

  if (previous.scriptId) {
    await client.updateSieveScript(scriptId, previous.content, previous.activeScriptId === scriptId, accountId);
    await restoreActive();
    void filterHooks.onSieveScriptChange.emit({ accountId, script: previous.content });
  } else {
    // An active script cannot be destroyed (RFC 9661), so switch back first.
    await restoreActive();
    await client.deleteSieveScript(scriptId, accountId);
  }
  void filterHooks.onFiltersSave.emit({ accountId });
}
