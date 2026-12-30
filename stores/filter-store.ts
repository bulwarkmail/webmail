import { create } from 'zustand';
import { registerAccountStore } from '@/lib/account-state-manager';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { FilterRule, VacationAudience, VacationForward, VacationSieveConfig } from '@/lib/jmap/sieve-types';
import type { SieveCapabilities, SieveScript } from '@/lib/jmap/core/sieve';
import { canAddVacationInclude, parseScript, withVacationInclude, type ParseResult, type ScriptComments } from '@/lib/sieve/parser';
import { includedNames, leadingInclude } from '@/lib/sieve/script-actions';
import type { PluginSection } from '@/lib/sieve/plugin-sections';
import {
  FILTERS_SCRIPT_NAME, findServerVacationScript, generateScript, isManagedScriptName, isServerVacationScript,
  supportsSpamGuard, VACATION_SCRIPT_NAME,
} from '@/lib/sieve/generator';
import {
  FiltersChangedError, FiltersNotLoadedError, OpaqueFiltersError, UnsureFiltersError, applyScriptTransforms, assertFiltersSaveAllowed, autoReplyIsOff,
  deleteFiltersScript, filterRuleToView, isScriptUnchanged, isVacationAudienceIdle, type KnownScript,
  readAccountFilters, renderFiltersScript, supportsInclude, vacationScriptToInclude, writeFiltersScript,
  writeReadFilters,
} from '@/lib/filters/account-filters';
import { pickFiltersScript } from '@/lib/filters/pick-script';
import { countKeywordUses, renameKeywordInRules } from '@/lib/sieve/keyword-rename';
import { filterHooks } from '@/lib/plugin-hooks';
import { worstCaseForwards } from '@/lib/filters/forward-limit';
import { supportsPeriods } from '@/lib/sieve/period';
import { isValidVacationForward, withVacationPeriod } from '@/lib/sieve/vacation-forward';
import { isValidVacationAudience, withAudiencePeriod } from '@/lib/sieve/vacation-audience';
import { debug } from '@/lib/debug';

/** What a tag rename managed to do to the filters that name the tag. */
export interface KeywordRenameOutcome {
  /** Filter actions rewritten to the new tag id. */
  changed: number;
  /**
   * References to the old tag left in place because the script is hand-edited
   * and is kept verbatim. The caller should tell the user, who has to fix those
   * by hand - nothing else will.
   */
  unhandled: number;
}

function emitFiltersLoaded(rules: FilterRule[]): void {
  if (filterHooks.onFiltersLoaded.size > 0) void filterHooks.onFiltersLoaded.emit(rules.map(filterRuleToView));
}

type RuleChange = 'added' | 'updated' | 'deleted' | 'reordered' | 'toggled';

function emitRuleChange(ruleId: string, change: RuleChange): void {
  void filterHooks.onFilterRuleChange.emit({ ruleId, change });
}

/** Rules from other clients and hand-edited scripts are read-only here. */
function isEditableRule(rules: FilterRule[], ruleId: string): boolean {
  const rule = rules.find(r => r.id === ruleId);
  return !!rule && rule.origin !== 'external' && rule.origin !== 'opaque';
}

interface FilterStore {
  rules: FilterRule[];
  isLoading: boolean;
  isSaving: boolean;
  error: string | null;
  isSupported: boolean;
  sieveCapabilities: SieveCapabilities | null;
  activeScriptId: string | null;
  isOpaque: boolean;
  rawScript: string;
  vacationSettings: VacationSieveConfig | null;
  externalRequires: string[];
  includeVacation: boolean;
  /** The vacation script `includeVacation` names (see vacationScriptToInclude). */
  vacationScriptName: string;
  /** Forwarding from the vacation card; carried through every save. */
  vacationForward: VacationForward | null;
  /** Who gets the auto-reply, when not everyone; carried through every save. */
  vacationAudience: VacationAudience | null;
  /** The audience waits while the auto-reply is off (see isVacationAudienceIdle), as of the last load. */
  vacationAudienceIdle: boolean;
  /** The host's server rules region (lib/sieve/server-rules); carried through every save. */
  serverRules: string;
  /** Plugin sections the script had (lib/sieve/plugin-sections); carried through every save. */
  pluginSections: PluginSection[];
  /** Comments of the script that belong to no rule; carried through every save. */
  scriptComments: ScriptComments | null;
  selectedAccountId: string | null;
  /**
   * Whose filters the store holds, read to the end; null before the first
   * read, while one is running and after one that failed. Only then can they
   * be saved (see assertFiltersLoaded).
   */
  loadedFrom: { client: IJMAPClient; accountId: string } | null;
  /**
   * The script on the server as the last read or save left it. A save goes
   * out only while the server still has it: whatever another tab or client
   * wrote since would be lost.
   */
  serverScript: KnownScript | null;
  /**
   * The scripts to pick from while none is on and nothing tells which one ran
   * (pickFiltersScript); empty otherwise. A save switches the shown one on.
   */
  scriptChoice: Pick<SieveScript, 'id' | 'name'>[];

  setSupported: (supported: boolean) => void;
  fetchFilters: (client: IJMAPClient, accountId?: string, options?: { background?: boolean }) => Promise<void>;
  selectAccount: (client: IJMAPClient, accountId: string) => Promise<void>;
  /** Shows another script of `scriptChoice`. */
  showScript: (client: IJMAPClient, scriptId: string) => Promise<void>;
  activateScript: (client: IJMAPClient) => Promise<void>;
  /** `removedSections`: plugin sections the user took out, whatever a plugin puts back on this save. */
  saveFilters: (client: IJMAPClient, removedSections?: readonly string[]) => Promise<void>;
  /**
   * An empty script was saved in the raw editor: delete the script. One that
   * also carries the auto-reply, its forwarding or the host's server rules is
   * kept with those alone, since they have their own settings.
   */
  removeScript: (client: IJMAPClient) => Promise<void>;
  renameKeywordInFilters: (client: IJMAPClient, oldId: string, newId: string) => Promise<KeywordRenameOutcome>;
  validateScript: (client: IJMAPClient, content: string) => Promise<{ isValid: boolean; errors?: string[] }>;
  addRule: (rule: FilterRule) => void;
  updateRule: (ruleId: string, updates: Partial<FilterRule>) => void;
  deleteRule: (ruleId: string) => void;
  /** Take a rule another app or a person wrote out of the script. */
  removeScriptRule: (ruleId: string) => void;
  /** Take a kept plugin section out of the script; the next save writes it without. */
  removePluginSection: (id: string) => void;
  reorderRules: (ruleIds: string[]) => void;
  toggleRule: (ruleId: string) => void;
  setRawScript: (content: string) => void;
  resetToVisualBuilder: () => void;
  clearState: () => void;
}

/**
 * Bumped by every fetch, account selection and reset. A fetch that is no
 * longer the latest when its answer arrives drops it: an account switch
 * during the fetch would otherwise leave one account's rules and script id
 * in place for the next account, and the next save would upload them there.
 */
let fetchGeneration = 0;

/** Changes when the view is emptied for another login. */
let loginTurn = 0;

/**
 * Whether the view still holds the filters it held when this was called: the
 * same login's, of the same account. What a save has to say after an account
 * switch is not about the rules on screen any more.
 */
export function watchFilters(): () => boolean {
  const turn = loginTurn;
  const account = useFilterStore.getState().selectedAccountId;
  return () => {
    const now = useFilterStore.getState().selectedAccountId;
    // An account not named yet is the login's own, which the first load names.
    return turn === loginTurn && (account === null || now === null || now === account);
  };
}

/**
 * Throws FiltersNotLoadedError unless the store holds the filters of its
 * account as read through this client. A save replaces the whole script, so
 * from anything else it would delete what was not read.
 */
export function assertFiltersLoaded(client: IJMAPClient): void {
  const { loadedFrom, selectedAccountId, isLoading } = useFilterStore.getState();
  if (loadedFrom?.client === client && loadedFrom.accountId === selectedAccountId) return;
  throw new FiltersNotLoadedError({ stillReading: isLoading });
}

/** How long a change waits for a running read of the filters. */
const READ_WAIT_MS = 10_000;

/**
 * Waits for a running read of the filters on screen, so that a change can be
 * made to what it brings: null when they are loaded and nothing has to wait.
 * Throws or rejects with FiltersNotLoadedError when no read is running, it
 * fails, takes too long, or another account comes on screen.
 */
export function filtersReady(client: IJMAPClient): Promise<void> | null {
  const isLoaded = () => {
    try {
      assertFiltersLoaded(client);
      return true;
    } catch (error) {
      if (error instanceof FiltersNotLoadedError && error.stillReading) return false;
      throw error;
    }
  };
  if (isLoaded()) return null;
  const isOnScreen = watchFilters();
  return new Promise((resolve, reject) => {
    const end = (settle: () => void) => {
      clearTimeout(timer);
      unsubscribe();
      settle();
    };
    const timer = setTimeout(() => end(() => reject(new FiltersNotLoadedError({ stillReading: true }))), READ_WAIT_MS);
    const unsubscribe = useFilterStore.subscribe(() => {
      try {
        if (!isOnScreen()) throw new FiltersNotLoadedError();
        if (isLoaded()) end(resolve);
      } catch (error) {
        end(() => reject(error));
      }
    });
  });
}

/**
 * Whether no read of the filters began since this was called. After a save
 * that failed, only then is the change still in the store to be taken back.
 */
export function watchFilterReads(): () => boolean {
  const generation = fetchGeneration;
  return () => generation === fetchGeneration;
}

/**
 * The save that runs now. The next one waits for it and goes by the script it
 * left, which is a change of this page's own. `left` never rejects; it has
 * the `error` of a save that failed.
 */
let runningSave: {
  client: IJMAPClient; accountId: string | null; generation: number;
  left: Promise<{ script: KnownScript | null; error?: unknown }>;
} | null = null;

/**
 * Reads the filters on screen again when the script on the server is another
 * one by now, so that a dialog's change goes in next to what is there. Throws
 * FiltersNotLoadedError when that cannot be found out.
 */
export async function readFiltersIfChanged(client: IJMAPClient): Promise<void> {
  const isOnScreen = watchFilters();
  if (runningSave?.client === client) await runningSave.left;
  const { serverScript, selectedAccountId } = useFilterStore.getState();
  if (!isOnScreen() || !serverScript || !selectedAccountId) return;
  if (await isScriptUnchanged(client, selectedAccountId, serverScript) || !isOnScreen()) return;
  await useFilterStore.getState().fetchFilters(client, selectedAccountId);
  if (isOnScreen()) await filtersReady(client);
}

/** What the filter view holds for a parsed script, on load and after a raw save. */
function stateFromScript(result: ParseResult, vacationActive: boolean, content: string, capabilities: SieveCapabilities | null) {
  if (result.isOpaque) {
    // A conditional include would answer everyone after a reset. Leave it
    // out so both reset dialogs ask before switching the reply off.
    const name = supportsInclude(capabilities) && !vacationActive ? leadingInclude(content) : null;
    const include = name && isServerVacationScript(name) ? name : null;
    return {
      isOpaque: true,
      rules: [] as FilterRule[],
      vacationSettings: result.vacation || null,
      externalRequires: result.externalRequires,
      includeVacation: vacationActive || !!include,
      ...(include ? { vacationScriptName: include } : {}),
      vacationForward: null,
      vacationAudience: null,
      vacationAudienceIdle: false,
      serverRules: '',
      pluginSections: [],
      scriptComments: null,
    };
  }
  return {
    isOpaque: false,
    rules: result.rules,
    vacationSettings: result.vacation || null,
    externalRequires: result.externalRequires,
    includeVacation: !!result.includeVacation || vacationActive,
    vacationForward: result.vacationForward ?? null,
    vacationAudience: result.vacationAudience ?? null,
    vacationAudienceIdle: !!result.vacationAudienceIdle,
    serverRules: result.serverRules ?? '',
    pluginSections: result.pluginSections ?? [],
    scriptComments: result.comments ?? null,
  };
}

export const useFilterStore = create<FilterStore>()((set, get) => ({
  rules: [],
  isLoading: false,
  isSaving: false,
  error: null,
  isSupported: false,
  sieveCapabilities: null,
  activeScriptId: null,
  isOpaque: false,
  rawScript: '',
  vacationSettings: null,
  externalRequires: [],
  includeVacation: false,
  vacationScriptName: VACATION_SCRIPT_NAME,
  vacationForward: null,
  vacationAudience: null,
  vacationAudienceIdle: false,
  serverRules: '',
  pluginSections: [],
  scriptComments: null,
  selectedAccountId: null,
  loadedFrom: null,
  serverScript: null,
  scriptChoice: [],

  setSupported: (supported) => set({ isSupported: supported }),

  fetchFilters: async (client, accountId, options) => {
    const generation = ++fetchGeneration;
    const stale = () => generation !== fetchGeneration;
    set({ isLoading: true, error: null, loadedFrom: null });
    try {
      const resolvedId =
        accountId || get().selectedAccountId || client.getSieveAccountId();
      set({ selectedAccountId: resolvedId });

      const capabilities = client.getSieveCapabilities(resolvedId);
      set({ sieveCapabilities: capabilities });

      const allScripts = await client.getSieveScripts(resolvedId, options);
      if (stale()) return;
      debug.log('filters', 'Sieve scripts fetched:', allScripts.length);

      // Saving activates the filters script, which switches off an active
      // server vacation script. Include it instead so both keep working.
      const vacationTookOver = allScripts.some(s => s.isActive && isServerVacationScript(s.name));
      const vacationActive = vacationTookOver && supportsInclude(capabilities);

      const { script: activeScript, content, parsed: result, unsure } = await pickFiltersScript(
        allScripts,
        (script) => client.getSieveScriptContent(script.blobId, resolvedId, options),
        // A read in the background leaves the one picked on screen.
        { shown: get().scriptChoice.length > 0 ? get().activeScriptId : null },
      );
      if (stale()) return;
      if (!activeScript) {
        emitFiltersLoaded([]);
        set({
          isLoading: false,
          rules: [],
          activeScriptId: null,
          rawScript: '',
          isOpaque: false,
          loadedFrom: { client, accountId: resolvedId },
          serverScript: { id: null, isActive: false, content: '', vacationActive: vacationTookOver },
          scriptChoice: [],
          vacationSettings: null,
          externalRequires: [],
          includeVacation: vacationActive,
          vacationScriptName: vacationScriptToInclude(allScripts),
          vacationForward: null,
          vacationAudience: null,
          vacationAudienceIdle: false,
          serverRules: '',
          pluginSections: [],
          scriptComments: null,
        });
        return;
      }

      set({ activeScriptId: activeScript.id, rawScript: content });

      const audienceIdle = await isVacationAudienceIdle(client, resolvedId, allScripts, activeScript, result, options);
      if (stale()) return;
      if (result.isOpaque) debug.log('filters', 'Sieve script is opaque (hand-edited)');
      else debug.log('filters', 'Parsed', result.rules.length, 'filter rules');
      emitFiltersLoaded(result.isOpaque ? [] : result.rules);
      set({
        isLoading: false,
        loadedFrom: { client, accountId: resolvedId },
        serverScript: { id: activeScript.id, isActive: activeScript.isActive, content, vacationActive: vacationTookOver },
        scriptChoice: unsure
          ? allScripts.filter(s => !isServerVacationScript(s.name)).map(({ id, name }) => ({ id, name }))
          : [],
        vacationScriptName: vacationScriptToInclude(allScripts, result),
        ...stateFromScript(result, vacationActive, content, capabilities),
        vacationAudienceIdle: audienceIdle,
      });
    } catch (error) {
      if (stale()) return;
      debug.error('Failed to fetch filters:', error);
      set({
        isLoading: false,
        error: error instanceof Error ? error.message : 'Failed to fetch filters',
      });
    }
  },

  selectAccount: async (client, accountId) => {
    // Reset parsed state so one account's rules/script never leak into another
    // before the re-fetch populates the new account's data.
    set({
      selectedAccountId: accountId,
      loadedFrom: null,
      rules: [],
      rawScript: '',
      activeScriptId: null,
      scriptChoice: [],
      isOpaque: false,
      vacationSettings: null,
      externalRequires: [],
      includeVacation: false,
      vacationScriptName: VACATION_SCRIPT_NAME,
      vacationForward: null,
      vacationAudience: null,
      vacationAudienceIdle: false,
      serverRules: '',
      pluginSections: [],
      scriptComments: null,
    });
    await get().fetchFilters(client, accountId);
  },

  showScript: async (client, scriptId) => {
    set({ activeScriptId: scriptId });
    await get().fetchFilters(client);
  },

  activateScript: async (client) => {
    assertFiltersLoaded(client);
    const {
      serverScript, selectedAccountId: accountId, rules, includeVacation, vacationScriptName,
      vacationAudienceIdle, sieveCapabilities,
    } = get();
    if (!accountId || !serverScript?.id) throw new FiltersNotLoadedError();
    const isOnScreen = watchFilters();
    const turn = loginTurn;
    set({ isSaving: true });
    try {
      await assertFiltersSaveAllowed(rules);
      if (!await isScriptUnchanged(client, accountId, serverScript)) throw new FiltersChangedError();
      let content = serverScript.content;
      const alreadyIncluded = includedNames(content).some(name => name === vacationScriptName ||
        (isManagedScriptName(name) && isManagedScriptName(vacationScriptName)));
      if (serverScript.vacationActive && includeVacation && canAddVacationInclude(content, parseScript(content)) && !alreadyIncluded) {
        const audienceIdle = vacationAudienceIdle && await autoReplyIsOff(client, accountId || undefined);
        content = withVacationInclude(content, vacationScriptName, {
          vacationAudienceIdle: audienceIdle,
          extensions: sieveCapabilities?.sieveExtensions,
        });
        await client.updateSieveScript(serverScript.id, content, true, accountId);
      } else {
        await client.activateSieveScript(serverScript.id, accountId);
      }
      void filterHooks.onFiltersSave.emit({ accountId });
      void filterHooks.onSieveScriptChange.emit({ accountId, script: content });
    } catch (error) {
      if (error instanceof FiltersChangedError && isOnScreen()) await get().fetchFilters(client, accountId);
      throw error;
    } finally {
      if (turn === loginTurn) set({ isSaving: false });
    }
    if (isOnScreen()) await get().fetchFilters(client, accountId);
  },

  saveFilters: async (client, removedSections) => {
    assertFiltersLoaded(client);
    const generation = fetchGeneration;
    set({ isSaving: true, error: null });
    const turn = loginTurn;
    const isOnScreen = watchFilters();
    // The next login's view is empty of this save; another account's of the
    // same login only stops waiting for it.
    const setHere = (patch: Partial<FilterStore>) => {
      if (isOnScreen()) set(patch);
      else if (turn === loginTurn) set({ isSaving: false });
    };
    const {
      isOpaque, rawScript, rules, activeScriptId, vacationSettings, externalRequires, includeVacation,
      vacationScriptName, vacationForward, vacationAudience, vacationAudienceIdle, selectedAccountId, sieveCapabilities,
      serverRules, pluginSections, scriptComments, serverScript,
    } = get();
    // What the server has to have for this save to go out.
    let known = serverScript;
    const before = runningSave?.client === client && runningSave.accountId === selectedAccountId ? runningSave : null;
    type Left = { script: KnownScript | null; error?: unknown };
    let finish = (_left: Left) => {};
    const own = { client, accountId: selectedAccountId, generation, left: new Promise<Left>((resolve) => { finish = resolve; }) };
    runningSave = own;
    let failure: unknown;
    let followsFailed = false;
    try {
      // Throws FiltersSaveVetoedError (handled below like any failed save,
      // so the settings UI puts its optimistic change back).
      await assertFiltersSaveAllowed(rules);

      let content: string;
      if (isOpaque) {
        content = rawScript;
      } else {
        // For every sender only with the server's word that the auto-reply
        // is off right now: this page may have been loaded before another
        // tab or client turned it on.
        const audienceIdle = vacationAudienceIdle && await autoReplyIsOff(client, selectedAccountId || undefined);
        content = generateScript(rules, vacationSettings || undefined, {
          externalRequires,
          includeVacation,
          vacationScriptName,
          vacationForward,
          vacationAudience,
          vacationAudienceIdle: audienceIdle,
          extensions: sieveCapabilities?.sieveExtensions,
          serverRules,
          pluginSections,
          comments: scriptComments,
        });
      }
      if (before) {
        const left = await before.left;
        // Its change is in these rules, unless they were read again since.
        // One that failed must not go out with them after all.
        if (before.generation === generation) {
          known = left.script;
          if (left.error !== undefined) {
            followsFailed = true;
            throw left.error;
          }
        }
      }
      const expected = known;
      const assertUnchanged = async () => {
        if (!expected || !selectedAccountId || await isScriptUnchanged(client, selectedAccountId, expected)) return;
        throw new FiltersChangedError();
      };
      const written = await writeFiltersScript(
        client, selectedAccountId || null, content, expected ? expected.id : activeScriptId, assertUnchanged,
        removedSections,
      );
      known = { id: written.scriptId, isActive: true, content: written.content, vacationActive: false };
      if (isOnScreen()) set({ activeScriptId: written.scriptId, serverScript: known, scriptChoice: [] });

      if (isOpaque) {
        // A script saved from the raw editor is read the way a page load
        // reads it: one the builder understands shows its rules again.
        const result = parseScript(written.content);
        setHere({ isSaving: false, rawScript: written.content, ...stateFromScript(result, false, written.content, sieveCapabilities) });
      } else {
        // The sections as written now, so the next save keeps these and
        // not the ones this save replaced.
        const pluginSections = parseScript(written.content).pluginSections ?? [];
        setHere({ isSaving: false, rawScript: written.content, pluginSections });
      }
      debug.log('filters', 'Filters saved successfully');
      // A read that began during the save may have brought the script from before it.
      if (generation !== fetchGeneration && isOnScreen()) void get().fetchFilters(client);
    } catch (error) {
      failure = error;
      debug.error('Failed to save filters:', error);
      // Not `error`: that one says the filters could not be loaded. The caller
      // reports this one and puts its change back.
      setHere({ isSaving: false });
      // Shows what is there now, for the change to be made again. After two
      // saves that failed, what each puts back would not fit together.
      const readAgain = followsFailed ? generation === fetchGeneration : error instanceof FiltersChangedError;
      if (readAgain && isOnScreen()) await get().fetchFilters(client);
      throw error;
    } finally {
      finish({ script: known, error: failure });
      if (runningSave === own) runningSave = null;
    }
  },

  removeScript: async (client) => {
    assertFiltersLoaded(client);
    const turn = loginTurn;
    const isOnScreen = watchFilters();
    const {
      serverScript, selectedAccountId: accountId, vacationSettings, includeVacation, vacationForward, vacationAudience,
      serverRules, externalRequires, pluginSections, rawScript, sieveCapabilities,
    } = get();
    if (!accountId || !serverScript?.id) throw new FiltersNotLoadedError();
    // Saving activates the result. Only a running script has replies or
    // server rules to keep running when the user's filters are removed.
    if (serverScript.isActive && (vacationSettings?.isEnabled || includeVacation || vacationForward || vacationAudience || serverRules)) {
      const stillThere = watchFilterReads();
      get().resetToVisualBuilder();
      set({ externalRequires, pluginSections: [] });
      try {
        await get().saveFilters(client, pluginSections.map(section => section.id));
      } catch (error) {
        if (stillThere()) {
          const included = serverScript.vacationActive && supportsInclude(sieveCapabilities);
          set({ rawScript, ...stateFromScript(parseScript(rawScript), included, rawScript, sieveCapabilities) });
        }
        throw error;
      }
      return;
    }
    set({ isSaving: true });
    try {
      await deleteFiltersScript(client, accountId, serverScript);
    } catch (error) {
      if (error instanceof FiltersChangedError && isOnScreen()) await get().fetchFilters(client, accountId);
      throw error;
    } finally {
      if (turn === loginTurn) set({ isSaving: false });
    }
    // What the account has now: nothing, or another script that was idle.
    if (isOnScreen()) await get().selectAccount(client, accountId);
  },

  /**
   * Follows a renamed tag into this account's filters.
   *
   * Renaming a tag changes its id, and therefore the `$label:` keyword a rule
   * writes. Migrating only the messages (`migrateKeyword`) would leave the rule
   * tagging new mail under the old id, which nothing names any more - the rule
   * looks broken while running exactly as written.
   *
   * The script is fetched and written back on its own rather than through
   * `fetchFilters`/`saveFilters`, so a rename from the tag settings never
   * disturbs which account an open filter view is showing. That view is updated
   * in place when it happens to be showing this same account.
   *
   * A hand-edited (opaque) script is left alone - it has no parsed rules to
   * rewrite and re-generating it would discard the user's own Sieve - and its
   * remaining references are reported instead. Upload failures propagate.
   */
  renameKeywordInFilters: async (client, oldId, newId) => {
    const nothing: KeywordRenameOutcome = { changed: 0, unhandled: 0 };
    if (!oldId || !newId || oldId === newId) return nothing;
    if (!client.supportsSieve()) return nothing;

    // The account that runs the rules. A rule can only tag mail arriving in
    // its own account, so this is the one to rewrite even in a session where
    // the Sieve and mail primaries are different accounts - which RFC 8620
    // permits, and which the caller's message migration, bound to the mail
    // primary, would not have covered anyway.
    const accountId = client.getSieveAccountId();
    // The same read, render and write a normal save and a rule made from a
    // message use, so the vacation include, forwarding, audience and the
    // plugin pipeline survive the rename.
    const filters = await readAccountFilters(client, accountId);
    if (!filters.script || filters.activeScriptId !== filters.script.id) {
      // Nothing is filtering mail right now. Writing would activate the
      // script, and a tag rename must not switch someone's filters back on.
      return nothing;
    }
    if (filters.parsed.isOpaque) {
      return { changed: 0, unhandled: countKeywordUses(filters.content, oldId) };
    }

    // Ids repeat between logins: the view may be another one's by the time this is written.
    const isOnScreen = watchFilters();
    const generation = fetchGeneration;
    const { rules, changed } = renameKeywordInRules(filters.parsed.rules, oldId, newId);
    if (changed === 0) return { changed: 0, unhandled: countKeywordUses(filters.content, oldId) };

    // A plugin can veto filter saves; the caller warns when this throws.
    const scriptId = filters.script.id;
    const written = await writeReadFilters(client, filters, rules, () =>
      writeFiltersScript(client, accountId, renderFiltersScript(rules, filters), scriptId));
    // Count what still names the old tag in the script actually written,
    // after the plugin transform: a rule kept verbatim, a test comparing
    // against the keyword, or a section a plugin just grafted back on.
    const unhandled = countKeywordUses(written.content, oldId);
    debug.log('filters', 'Renamed tag in', changed, 'filter action(s)');

    const state = get();
    if (!isOnScreen() || state.selectedAccountId !== accountId) return { changed, unhandled };
    if (generation !== fetchGeneration) {
      // A read that began since may have brought the script from before the rename.
      void state.fetchFilters(client, accountId);
    } else if (!state.isOpaque) {
      set({
        rules, rawScript: written.content, activeScriptId: written.scriptId,
        serverScript: { id: written.scriptId, isActive: true, content: written.content, vacationActive: false },
      });
    }
    return { changed, unhandled };
  },

  validateScript: async (client, content) => {
    return client.validateSieveScript(content, get().selectedAccountId || undefined);
  },

  addRule: (rule) => {
    // Insert new bulwark rules before external/opaque rules so Bulwark's
    // managed section stays contiguous.
    set((state) => {
      const bulwark = state.rules.filter(r => !r.origin || r.origin === 'bulwark');
      const external = state.rules.filter(r => r.origin === 'external' || r.origin === 'opaque');
      return { rules: [...bulwark, rule, ...external] };
    });
    emitRuleChange(rule.id, 'added');
  },

  updateRule: (ruleId, updates) => {
    if (!isEditableRule(get().rules, ruleId)) return;
    set((state) => ({
      rules: state.rules.map(r => {
        if (r.id !== ruleId) return r;
        if (r.origin === 'external' || r.origin === 'opaque') return r; // read-only
        return { ...r, ...updates };
      }),
    }));
    emitRuleChange(ruleId, 'updated');
  },

  removeScriptRule: (ruleId) => {
    set((state) => ({ rules: state.rules.filter(r => r.id !== ruleId) }));
    emitRuleChange(ruleId, 'deleted');
  },

  removePluginSection: (id) => {
    set((state) => ({ pluginSections: state.pluginSections.filter((section) => section.id !== id) }));
  },

  deleteRule: (ruleId) => {
    if (!isEditableRule(get().rules, ruleId)) return;
    set((state) => ({
      rules: state.rules.filter(r => {
        if (r.id !== ruleId) return true;
        return r.origin === 'external' || r.origin === 'opaque';
      }),
    }));
    emitRuleChange(ruleId, 'deleted');
  },

  reorderRules: (ruleIds) => {
    const before = get().rules;
    // Only reorder bulwark rules; external rules always stay at the end in
    // their original order.
    set((state) => {
      const bulwarkMap = new Map(
        state.rules.filter(r => !r.origin || r.origin === 'bulwark').map(r => [r.id, r]),
      );
      const external = state.rules.filter(r => r.origin === 'external' || r.origin === 'opaque');
      const reordered = ruleIds.map(id => bulwarkMap.get(id)).filter(Boolean) as FilterRule[];
      return { rules: [...reordered, ...external] };
    });
    // A reorder moves several rules at once, so the first rule that changed
    // place stands for it.
    const moved = get().rules.find((r, i) => r.id !== before[i]?.id);
    if (moved) emitRuleChange(moved.id, 'reordered');
  },

  toggleRule: (ruleId) => {
    if (!isEditableRule(get().rules, ruleId)) return;
    set((state) => ({
      rules: state.rules.map(r => {
        if (r.id !== ruleId) return r;
        if (r.origin === 'external' || r.origin === 'opaque') return r; // read-only
        return { ...r, enabled: !r.enabled };
      }),
    }));
    emitRuleChange(ruleId, 'toggled');
  },

  setRawScript: (content) => set({ rawScript: content }),

  resetToVisualBuilder: () => set({ isOpaque: false, rawScript: '', rules: [], externalRequires: [], scriptComments: null }),

  clearState: () => {
    fetchGeneration++;
    loginTurn++;
    set({
      rules: [],
      isLoading: false,
      isSaving: false,
      error: null,
      isSupported: false,
      sieveCapabilities: null,
      activeScriptId: null,
      isOpaque: false,
      rawScript: '',
      vacationSettings: null,
      externalRequires: [],
      includeVacation: false,
      vacationScriptName: VACATION_SCRIPT_NAME,
      vacationForward: null,
      vacationAudience: null,
      vacationAudienceIdle: false,
      serverRules: '',
      pluginSections: [],
      scriptComments: null,
      selectedAccountId: null,
      loadedFrom: null,
      serverScript: null,
      scriptChoice: [],
    });
  },
}));

/** The account's active script; null when that is the server's vacation script, none, or not known. */
export async function readActiveFiltersId(client: IJMAPClient, accountId?: string): Promise<string | null> {
  try {
    const scripts = await client.getSieveScripts(accountId || client.getSieveAccountId(), { fresh: true });
    return scripts.find(s => s.isActive && !isServerVacationScript(s.name))?.id ?? null;
  } catch {
    return null;
  }
}

/** The account's scripts, and the one that holds the user's filters (pickFiltersScript). */
async function loadManagedScript(
  client: IJMAPClient,
  accountId: string,
  lastActive: string | null = null,
  ...options: [{ fresh: true }?]
) {
  const scripts = await client.getSieveScripts(accountId, ...options);
  const vacationScript = findServerVacationScript(scripts);
  const { script, parsed, unsure } =
    await pickFiltersScript(scripts, (s) => client.getSieveScriptContent(s.blobId, accountId), { lastActive });
  return { scripts, vacationScript, target: script ?? undefined, parsed: !script || parsed.isOpaque ? undefined : parsed, unsure };
}

/** What the vacation card needs from the account's filters script. */
export interface VacationFilters {
  /**
   * The active filters script runs Stalwart's "vacation" script, which
   * VacationResponse.isEnabled reads as off: up to Stalwart 1.1 because the
   * vacation script itself is not the active one, from 1.2 because the
   * server no longer writes it (one from before the update, which still
   * answers). An included "managed" needs no help: 1.2 reads that one right,
   * and the include of it says nothing about the auto-reply (it stays while
   * the auto-reply is off, see syncVacationWithFilters).
   */
  includesVacation: boolean;
  /**
   * Stalwart's "vacation" script, if there is one. Up to 1.1 VacationResponse
   * writes it; from 1.2 it is left over from before the update and still
   * answers while it is the active script, though VacationResponse reads as
   * off. It holds the reply set before the update.
   */
  stalwartVacation: { blobId: string; isActive: boolean } | null;
  /** The forwarding as stored, on or off; null when none is set up. */
  forward: VacationForward | null;
  /**
   * Forwarding can be set up: it runs from the filters script next to the
   * included vacation script, so it needs `include`, a script Bulwark can
   * read, a server that allows a redirect and what the block uses besides
   * (its period, its spam check, the copy). Forwarding that is on is offered
   * all the same, so that it can be switched off.
   */
  forwardAvailable: boolean;
  /** Who gets the auto-reply as stored; null when everyone does. */
  audience: VacationAudience | null;
  /**
   * The auto-reply can be narrowed to some senders: it then runs from the
   * filters script, so this needs `include`, `envelope` and a script Bulwark
   * can read.
   */
  audienceAvailable: boolean;
  /**
   * Forwarding that is on, or an auto-reply for some senders only, is stored
   * but does not run: both run only from the active filters script, and
   * Stalwart's own vacation script took over (a save cut short, another
   * client), or no script runs at all. Saving the card sets it right. Where
   * "managed" took over, whether the audience should run depends on the
   * auto-reply: see audienceIdle.
   */
  notRunning: boolean;
  /**
   * An audience is stored, and "managed" runs for every sender: as the
   * active script, or included by the active filters script outside the
   * audience test. That is as it should be while the auto-reply is off (see
   * syncVacationWithFilters). While it is on (another client turned it on, a
   * save cut short), the audience does not run until the card is saved.
   */
  audienceIdle: boolean;
  /**
   * The most forwards the filter rules let one message collect (see
   * worstCaseForwards). Forwarding that keeps a copy runs ahead of them, so
   * it shares the server's redirect limit with these.
   */
  otherForwards: number;
  /** No filter script is on, and nothing tells which of several ran (see pickFiltersScript). */
  filtersOff: boolean;
}

/** See VacationFilters.notRunning. */
function storedButIdle(
  filtersActive: boolean,
  vacationActive: boolean,
  forward: VacationForward | null,
  audience: VacationAudience | null,
): boolean {
  if (filtersActive) return false;
  return !!forward?.enabled || (!!audience && vacationActive);
}

/** The server runs the forwarding block: a redirect, its period, its spam check and the copy. */
function canForward(capabilities: SieveCapabilities | null | undefined): boolean {
  const extensions = capabilities?.sieveExtensions;
  return capabilities?.maxNumberRedirects !== 0 &&
    supportsPeriods(extensions) &&
    supportsSpamGuard(extensions) &&
    !!extensions?.includes('copy');
}

export async function readVacationFilters(client: IJMAPClient, accountId?: string): Promise<VacationFilters> {
  const sieveAccountId = accountId || client.getSieveAccountId();
  const capabilities = client.getSieveCapabilities(sieveAccountId);
  const { scripts, vacationScript, target, parsed, unsure } = await loadManagedScript(client, sieveAccountId);
  const filtersUsable = !unsure && supportsInclude(capabilities) && !(target && !parsed);
  const forward = parsed?.vacationForward ?? null;
  const audience = parsed?.vacationAudience ?? null;
  const included = target?.isActive && parsed?.includeVacation ? parsed.vacationScriptName ?? VACATION_SCRIPT_NAME : null;
  const stalwartVacation = scripts.find(s => s.name === VACATION_SCRIPT_NAME);
  const managedActive = !!vacationScript?.isActive && isManagedScriptName(vacationScript.name);
  return {
    includesVacation: !!included && !isManagedScriptName(included) && scripts.some(s => s.name === included),
    stalwartVacation: stalwartVacation ? { blobId: stalwartVacation.blobId, isActive: stalwartVacation.isActive } : null,
    forward,
    forwardAvailable: filtersUsable && (canForward(capabilities) || !!forward?.enabled),
    audience,
    // Told apart by the envelope sender, which the auto-reply goes to.
    audienceAvailable: filtersUsable && !!capabilities?.sieveExtensions?.includes('envelope'),
    // An active "vacation" script answers; an active "managed" may run the
    // server's own rules only.
    notRunning: storedButIdle(!!target?.isActive, !!vacationScript?.isActive && !managedActive, forward, audience),
    audienceIdle: !!audience && (managedActive || (!!included && !!parsed?.vacationAudienceIdle)),
    otherForwards: worstCaseForwards(parsed?.rules ?? []),
    filtersOff: unsure,
  };
}

// The same moment, however it is written: the server hands the vacation's
// dates back in its own form. No moment on both sides is the same as well.
export function sameMoment(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return a === b || Date.parse(a) === Date.parse(b);
}

function sameForward(a: VacationForward | null, b: VacationForward | null): boolean {
  if (!a || !b) return a === b;
  return a.enabled === b.enabled && a.to === b.to && a.keepCopy === b.keepCopy &&
    sameMoment(a.activeFrom, b.activeFrom) && sameMoment(a.activeUntil, b.activeUntil);
}

function sameAudience(a: VacationAudience | null, b: VacationAudience | null): boolean {
  if (!a || !b) return a === b;
  return a.only === b.only && a.domains.join(',') === b.domains.join(',') &&
    sameMoment(a.activeFrom, b.activeFrom) && sameMoment(a.activeUntil, b.activeUntil);
}

/**
 * Keep the filters, the auto-reply and its forwarding running after
 * VacationResponse/set.
 *
 * Stalwart allows one active Sieve script and turns the auto-reply on by
 * activating its own vacation script ("vacation"; from 1.2 "managed"), which
 * switches every filter off. When that happened, re-activate the filters
 * script with an `include` of the vacation script; Stalwart 1.2 then leaves
 * the activation alone. When the auto-reply is turned off, drop the include
 * of "vacation". One of "managed" stays: that script also runs the server's
 * own mail rules and sender lists, and answers nobody while the auto-reply
 * is off. It then runs for every sender: an audience narrows the include
 * only while the auto-reply is on.
 *
 * `forward` replaces the stored forwarding (null removes it, undefined keeps
 * it). Forwarding runs with or without the auto-reply, but only from an
 * active filters script, so for it the script is activated even without
 * rules, and created when there is none. `audience` likewise replaces who
 * gets the auto-reply (null: everyone). `period` is the vacation's, which
 * whatever forwarding there is keeps to. So does the audience around
 * "managed": outside the period that script answers nobody and runs for
 * every sender. 'pending' is for a call ahead of a change to when the server
 * answers (the vacation store makes it): the audience then holds whatever
 * the period, until the call after the change brings the new one.
 *
 * `lastActive` is the script that was active before the change
 * (readActiveFiltersId). Where nobody knows which of several it was, none is
 * switched on just for its rules.
 */
export async function syncVacationWithFilters(
  client: IJMAPClient,
  enabled: boolean,
  accountId?: string,
  forward?: VacationForward | null,
  audience?: VacationAudience | null,
  period?: { from: string | null; until: string | null } | 'pending',
  lastActive: string | null = null,
): Promise<void> {
  const sieveAccountId = accountId || client.getSieveAccountId();
  const capabilities = client.getSieveCapabilities(sieveAccountId);
  const canInclude = supportsInclude(capabilities);
  if (enabled && !canInclude && forward === undefined && audience === undefined) return;

  const { scripts, vacationScript, target, parsed, unsure } =
    await loadManagedScript(client, sieveAccountId, lastActive, { fresh: true });
  const opaque = !!target && !parsed;
  const storedForward = parsed?.vacationForward ?? null;
  const storedAudience = parsed?.vacationAudience ?? null;
  const dates = period === 'pending' ? undefined : period;
  const managed = vacationScript && isManagedScriptName(vacationScript.name) ? vacationScript : undefined;
  const requestedForward = forward === undefined ? storedForward : forward;
  const nextForward = requestedForward && dates ? withVacationPeriod(requestedForward, dates) : requestedForward;
  const requestedAudience = audience === undefined ? storedAudience : audience;
  const nextAudience = !requestedAudience ? requestedAudience
    : period === 'pending' ? withAudiencePeriod(requestedAudience, null)
    : managed && dates ? withAudiencePeriod(requestedAudience, dates)
    : requestedAudience;
  const changed = !sameForward(storedForward, nextForward) || !sameAudience(storedAudience, nextAudience);

  const staleVacation = !enabled && managed && scripts.some(s => s.name === VACATION_SCRIPT_NAME && s.isActive);
  if (unsure) {
    if (changed) throw new UnsureFiltersError();
    if (staleVacation) await client.deactivateSieveScript(sieveAccountId);
    return;
  }
  if (changed) {
    // The card only offers these where they can be stored and run.
    if (opaque) throw new OpaqueFiltersError();
    if (!canInclude) throw new Error('Forwarding and reply recipients need the Sieve "include" extension');
    // The generator leaves out what it could not read back, and the save
    // would look done while nothing forwards, or everyone gets the reply.
    if (nextForward && !isValidVacationForward(nextForward)) throw new Error('Unusable vacation forwarding');
    if (nextAudience && !isValidVacationAudience(nextAudience)) throw new Error('Unusable vacation reply recipients');
  }
  if (opaque && staleVacation) await client.deactivateSieveScript(sieveAccountId);
  if ((enabled && !canInclude) || opaque) return;

  const rules = parsed?.rules ?? [];
  const forwarding = !!nextForward?.enabled;
  // The host's server rules run only from an active filters script.
  const serverRules = !!parsed?.serverRules;
  const hasRules = rules.length > 0;
  // The script as it stands has its include inside the test for the stored
  // audience, or outside it, where it runs for every sender.
  const includes = !!parsed?.includeVacation;
  const narrowed = includes && !!storedAudience && !parsed?.vacationAudienceIdle;
  // Whether the script written below includes the server's vacation script,
  // and for every sender although an audience is stored.
  let include = enabled;
  let audienceIdle = false;
  // "managed" is the active script although the auto-reply is off, over
  // filters that have something to run.
  let managedTookOver = false;
  if (enabled) {
    // Act when the vacation script took over from filters that must keep
    // running, or when something changed. An auto-reply for some senders
    // only must run from the filters script: on its own it answers everyone.
    const tookOver = !!vacationScript?.isActive && !target?.isActive;
    const needsFilters = hasRules || forwarding || !!nextAudience || serverRules;
    // An audience is stored but the include is not under its test: it was
    // written for every sender, or dropped, while the auto-reply was off. A
    // server that keeps the filters active beside the auto-reply (and
    // includes the vacation script itself) would answer everyone.
    const unnarrowed = !!storedAudience && !narrowed;
    if (!changed && !(tookOver && needsFilters) && !unnarrowed) return;
  } else {
    // A "vacation" script left over from before Stalwart 1.2 answers while
    // it is the active one: the server switches only its own "managed" off.
    // The filters take its place where they have something to run.
    if (staleVacation) {
      if (target && (hasRules || forwarding || serverRules)) {
        await client.activateSieveScript(target.id, sieveAccountId);
        target.isActive = true;
      } else {
        await client.deactivateSieveScript(sieveAccountId);
      }
    }
    // "managed" also runs the server's own mail rules and sender lists, and
    // answers nobody while the auto-reply is off. So an include of it stays.
    // Where it is still the active script, something in it runs (the server
    // switches it off itself otherwise): the filters take over with one.
    managedTookOver = canInclude && !!managed?.isActive && !target?.isActive &&
      (hasRules || forwarding || serverRules);
    include = managedTookOver || (
      canInclude && !!managed && !!parsed?.includeVacation &&
      isManagedScriptName(parsed.vacationScriptName ?? VACATION_SCRIPT_NAME)
    );
    // Forwarding and the host's server rules also run without the
    // auto-reply, from an active filters script; turning the auto-reply off
    // can leave no script active.
    const filtersIdle = (forwarding || serverRules) && !target?.isActive;
    const dropsInclude = includes && !include;
    // An include that stays runs for every sender while the auto-reply is
    // off: inside the audience test it would keep the server's own rules and
    // sender lists to those senders as well. It is written that way only
    // once the server says the auto-reply is off too: `enabled` is what the
    // caller last saw, and another client may have turned it on since.
    let off: Promise<boolean> | undefined;
    const replyIsOff = () => (off ??= autoReplyIsOff(client, accountId));
    const widens = include && narrowed && await replyIsOff();
    if (!changed && !dropsInclude && !managedTookOver && !filtersIdle && !widens) return;
    audienceIdle = include && !!nextAudience && await replyIsOff();
  }

  const content = await applyScriptTransforms(
    generateScript(rules, parsed?.vacation, {
      externalRequires: parsed?.externalRequires,
      includeVacation: include,
      vacationScriptName: vacationScript?.name ?? VACATION_SCRIPT_NAME,
      vacationForward: nextForward,
      vacationAudience: nextAudience,
      vacationAudienceIdle: audienceIdle,
      extensions: capabilities?.sieveExtensions,
      serverRules: parsed?.serverRules,
      pluginSections: parsed?.pluginSections,
      comments: parsed?.comments,
    }),
    sieveAccountId,
  );
  const activate = enabled || forwarding || serverRules || managedTookOver || !!target?.isActive;
  if (target) {
    await client.updateSieveScript(target.id, content, activate, sieveAccountId);
  } else {
    await client.createSieveScript(FILTERS_SCRIPT_NAME, content, activate, sieveAccountId);
  }
  debug.log('filters', include ? 'Filters include the vacation script' : 'Filters written without a vacation include');

  const store = useFilterStore.getState();
  if (store.selectedAccountId === sieveAccountId) {
    await store.fetchFilters(client, sieveAccountId);
  }
}

registerAccountStore('filter', {
  snapshot: () => {
    const s = useFilterStore.getState();
    return {
      rules: [...s.rules],
      isSupported: s.isSupported,
    };
  },
  restore: (snapshot) => useFilterStore.setState(snapshot),
  clear: () => useFilterStore.getState().clearState(),
  initFeature: (client, background) => {
    if (client.supportsSieve()) {
      const filterStore = useFilterStore.getState();
      filterStore.setSupported(true);
      filterStore.fetchFilters(client, undefined, background ? { background: true } : undefined)
        .catch((err) => debug.error('Failed to fetch filters:', err));
    }
  },
});
