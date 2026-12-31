import { create } from 'zustand';
import { registerAccountStore } from '@/lib/account-state-manager';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { VacationAudience, VacationForward } from '@/lib/jmap/sieve-types';
import type { VacationResponse } from '@/lib/jmap/types';
import { parseStalwartVacationScript, type StalwartVacationReply } from '@/lib/sieve/stalwart-vacation';
import { readActiveFiltersId, readVacationFilters, sameMoment, syncVacationWithFilters, type VacationFilters } from '@/stores/filter-store';
import { withVacationPeriod } from '@/lib/sieve/vacation-forward';
import { currentStoreEpoch } from '@/lib/store-epoch';
import { debug } from '@/lib/debug';
import { vacationHooks } from '@/lib/plugin-hooks';
import { vacationToView } from '@/lib/plugin-projection';
import { vacationReplyLoaded, vacationReplySaved } from '@/lib/vacation-calendar';

/** What the vacation card sets for forwarding; the period comes from the vacation. */
export type VacationForwardSettings = Pick<VacationForward, 'enabled' | 'to' | 'keepCopy'>;

/**
 * The vacation response was saved, but what the filters script carries for
 * it (forwarding, who gets the auto-reply) was not: forwarding may not run
 * or still run, and the auto-reply may go to the wrong senders.
 */
export class VacationFiltersError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : 'filters_save_error');
    this.name = 'VacationFiltersError';
  }
}

interface VacationStore {
  isEnabled: boolean;
  fromDate: string | null;
  toDate: string | null;
  subject: string;
  textBody: string;
  htmlBody: string | null;
  /** Forwarding as stored in the filters script; null when none is set up. */
  forward: VacationForward | null;
  /** The account's filters script can carry forwarding (see readVacationFilters). */
  forwardAvailable: boolean;
  /** Who gets the auto-reply as stored; null when everyone does. */
  audience: VacationAudience | null;
  /** The auto-reply can be narrowed to some senders (see readVacationFilters). */
  audienceAvailable: boolean;
  /** Stored forwarding or recipients do not run until the card is saved (see readVacationFilters). */
  notRunning: boolean;
  /**
   * The account has filters (Sieve) but they couldn't be read on the last
   * load, so whether the out-of-office forwards mail isn't known.
   */
  forwardUnknown: boolean;
  /** The most forwards the filter rules let one message collect (see readVacationFilters). */
  otherForwards: number;
  /** None of the account's filter scripts is on (see readVacationFilters). */
  filtersOff: boolean;
  /**
   * Set while the reply shown is one that only Stalwart's old "vacation"
   * script holds (see fetchVacationResponse), with the account it was read
   * for. The next save for that account sends it along, so that the server
   * answers with what the card shows.
   */
  replyOnlyInScript: { accountId: string | undefined } | null;
  isLoading: boolean;
  isSaving: boolean;
  error: string | null;
  isSupported: boolean;

  /** `background`: a load nobody on screen waits for (start-up off its page); it goes after what someone waits for. */
  fetchVacationResponse: (client: IJMAPClient, accountId?: string, options?: { background?: boolean }) => Promise<void>;
  /**
   * Saves the out-of-office reply. Resolves false when a plugin stopped the
   * change (onBeforeVacationUpdate), true once it was saved. Throws
   * VacationFiltersError when only the filters script part could not be saved.
   */
  updateVacationResponse: (client: IJMAPClient, updates: {
    isEnabled?: boolean;
    fromDate?: string | null;
    toDate?: string | null;
    subject?: string;
    textBody?: string;
    htmlBody?: string | null;
    /** null removes the forwarding, leaving it out keeps it as it is. */
    forward?: VacationForwardSettings | null;
    /** null lets everyone have the auto-reply, leaving it out keeps it as it is. */
    audience?: VacationAudience | null;
  }, accountId?: string) => Promise<boolean>;
  setSupported: (supported: boolean) => void;
  clearState: () => void;
}

/** Whether the server holds a reply at all: a text, a subject or a period. */
function hasReply(vacation: VacationResponse): boolean {
  return !!(vacation.subject || vacation.textBody || vacation.htmlBody || vacation.fromDate || vacation.toDate);
}

/** The reply in Stalwart's old "vacation" script (see parseStalwartVacationScript), or null. */
async function readStalwartVacation(
  client: IJMAPClient,
  blobId: string,
  accountId?: string,
): Promise<StalwartVacationReply | null> {
  try {
    return await parseStalwartVacationScript(
      await client.getSieveScriptContent(blobId, accountId || client.getSieveAccountId()),
    );
  } catch {
    return null;
  }
}

type VacationPeriod = { from: string | null; until: string | null };

/**
 * Stored forwarding or recipients do not run. While the auto-reply is on,
 * that goes for an audience that waits (VacationFilters.audienceIdle) and for
 * one that keeps to another period than the auto-reply's: another client
 * changed the auto-reply, or a save was cut short.
 */
function notRunning(filters: VacationFilters, isEnabled: boolean, period: VacationPeriod): boolean {
  if (filters.notRunning) return true;
  if (!isEnabled || !filters.audience) return false;
  const { activeFrom, activeUntil } = filters.audience;
  const otherPeriod = (activeFrom !== undefined || activeUntil !== undefined) &&
    !(sameMoment(activeFrom, period.from) && sameMoment(activeUntil, period.until));
  return filters.audienceIdle || otherPeriod;
}

/** The card's part of what the filters script holds. */
function fromFilters(filters: VacationFilters, isEnabled: boolean, period: VacationPeriod) {
  return {
    forward: filters.forward,
    forwardAvailable: filters.forwardAvailable,
    audience: filters.audience,
    audienceAvailable: filters.audienceAvailable,
    notRunning: notRunning(filters, isEnabled, period),
    otherForwards: filters.otherForwards,
    filtersOff: filters.filtersOff,
  };
}

/**
 * Whether the account has a filters script to read and sync. A shared
 * account goes by its own capabilities, which can lack Sieve where the
 * session has it (#1263); the own account by the session.
 */
function hasSieve(client: IJMAPClient, accountId?: string): boolean {
  return accountId ? client.accountSupports(accountId, 'urn:ietf:params:jmap:sieve') : client.supportsSieve();
}

// Each load, and each account switch (the store epoch), outdates the answers
// of the loads before it: one for another account must not land in the card
// on screen, where saving would write it to this account.
let loadGeneration = 0;

export const useVacationStore = create<VacationStore>()((set, get) => ({
  isEnabled: false,
  fromDate: null,
  toDate: null,
  subject: '',
  textBody: '',
  htmlBody: null,
  forward: null,
  forwardAvailable: false,
  audience: null,
  audienceAvailable: false,
  notRunning: false,
  forwardUnknown: false,
  otherForwards: 0,
  filtersOff: false,
  replyOnlyInScript: null,
  isLoading: false,
  isSaving: false,
  error: null,
  isSupported: false,

  fetchVacationResponse: async (client, accountId, options) => {
    const generation = ++loadGeneration;
    const epoch = currentStoreEpoch();
    const stale = () => generation !== loadGeneration || currentStoreEpoch() !== epoch;
    set({ isLoading: true, error: null });
    try {
      const vacation = await client.getVacationResponse(accountId, options);
      let reply: StalwartVacationReply = vacation;
      let replyOnlyInScript: VacationStore['replyOnlyInScript'] = null;
      let isEnabled = vacation.isEnabled;
      let filters: VacationFilters | null = null;
      const sieve = hasSieve(client, accountId);
      if (sieve) {
        filters = await readVacationFilters(client, accountId).catch(() => null);
        if (filters) {
          // Running from the filters script leaves the vacation script itself
          // inactive, so VacationResponse reports it as off. Stalwart 1.2 does
          // the same for a "vacation" script from before its update, which
          // still answers while it is the active one.
          isEnabled = isEnabled || filters.includesVacation || !!filters.stalwartVacation?.isActive;
          // From 1.2 Stalwart keeps the reply in "managed" and starts it
          // empty; one set before the update is only in the old script. The
          // card shows it, and the next save moves it to "managed". Not while
          // the server answers from "managed": that reply is the one in use,
          // empty or not.
          if (filters.stalwartVacation && !vacation.isEnabled && !hasReply(vacation)) {
            const old = await readStalwartVacation(client, filters.stalwartVacation.blobId, accountId);
            if (old) {
              reply = old;
              replyOnlyInScript = { accountId };
            }
          }
        }
      }
      if (stale()) return;
      if (vacationHooks.onVacationLoaded.size > 0) {
        void vacationHooks.onVacationLoaded.emit(vacationToView({ ...vacation, ...reply, isEnabled }));
      }
      set({
        isEnabled,
        fromDate: reply.fromDate,
        toDate: reply.toDate,
        subject: reply.subject || '',
        textBody: reply.textBody || '',
        htmlBody: reply.htmlBody,
        forward: null,
        forwardAvailable: false,
        audience: null,
        audienceAvailable: false,
        notRunning: false,
        otherForwards: 0,
        filtersOff: false,
        forwardUnknown: sieve && !filters,
        ...(filters ? fromFilters(filters, isEnabled, { from: reply.fromDate, until: reply.toDate }) : {}),
        replyOnlyInScript,
        isLoading: false,
      });
      // Out-of-office blocks the calendar (lib/vacation-calendar.ts): the
      // reply may have been set in another client.
      vacationReplyLoaded(client, accountId, { isEnabled, fromDate: reply.fromDate, toDate: reply.toDate, subject: reply.subject || '' });
    } catch (error) {
      if (stale()) return;
      set({
        isLoading: false,
        error: error instanceof Error ? error.message : 'fetch_error',
      });
    }
  },

  updateVacationResponse: async (client, updates, accountId) => {
    // The save itself goes to the account it was made for; only what it
    // leaves in the store is dropped once another load or account took over.
    const generation = loadGeneration;
    const epoch = currentStoreEpoch();
    const superseded = () => generation !== loadGeneration || currentStoreEpoch() !== epoch;
    const { forward: forwardSettings, audience, ...given } = updates;
    const before = get();
    // A reply that only Stalwart's old script holds goes along, with its
    // switch: a save that only turns the reply on (a plugin) or off (the
    // sidebar) would otherwise leave "managed" without it, and the server
    // would answer with its default text while the card shows the old one.
    const carried = before.replyOnlyInScript && before.replyOnlyInScript.accountId === accountId
      ? {
        isEnabled: before.isEnabled,
        fromDate: before.fromDate,
        toDate: before.toDate,
        subject: before.subject,
        textBody: before.textBody,
        htmlBody: before.htmlBody,
      }
      : {};
    const vacationUpdates = { ...carried, ...given };
    const next = vacationToView({
      id: 'singleton',
      isEnabled: before.isEnabled,
      fromDate: before.fromDate,
      toDate: before.toDate,
      subject: before.subject,
      textBody: before.textBody,
      htmlBody: before.htmlBody,
      ...vacationUpdates,
    });
    if (!(await vacationHooks.onBeforeVacationUpdate.intercept(next))) return false;
    set({ isSaving: true, error: null });
    // The change can make the server's own script the active one. Nobody can
    // tell afterwards which one was before.
    const needsSync = vacationUpdates.isEnabled !== undefined || forwardSettings !== undefined || audience !== undefined;
    const lastActive = needsSync && hasSieve(client, accountId) ? await readActiveFiltersId(client, accountId) : null;
    // The server is about to answer at other times: the auto-reply is turned
    // on, or its period moves. One for some senders only gets its test in
    // place first, for as long as it is on whatever the period: the filters
    // include the server's script for every sender while the auto-reply is
    // off and outside its period (see syncVacationWithFilters), and the sync
    // after the save would come a moment late.
    const moves = (next: string | null | undefined, previous: string | null) => next !== undefined && !sameMoment(next, previous);
    const answersAnew = (vacationUpdates.isEnabled ?? before.isEnabled) && (
      !before.isEnabled || moves(vacationUpdates.fromDate, before.fromDate) || moves(vacationUpdates.toDate, before.toDate)
    );
    const ahead = !!answersAnew && !!before.audience && audience !== null && hasSieve(client, accountId);
    if (ahead) {
      await syncVacationWithFilters(client, true, accountId, undefined, undefined, 'pending', lastActive).catch((error) => {
        debug.error('Failed to narrow the vacation include ahead of the auto-reply:', error);
      });
    }
    try {
      await client.setVacationResponse(vacationUpdates, accountId);
    } catch (error) {
      // The filters were narrowed for an auto-reply the server did not take.
      // They go back in line with what the server has, or a save that failed
      // would keep its own rules to the chosen senders. Where the server
      // cannot be asked, they stay narrowed: that answers nobody else, and
      // the next save of the card sets it right.
      if (ahead) {
        try {
          const kept = await client.getVacationResponse(accountId);
          await syncVacationWithFilters(
            client, before.isEnabled, accountId, undefined, undefined, { from: kept.fromDate, until: kept.toDate }, lastActive,
          );
        } catch (syncError) {
          debug.error('Failed to bring the filters back in line with the vacation response:', syncError);
        }
      }
      set(superseded()
        ? { isSaving: false }
        : { isSaving: false, error: error instanceof Error ? error.message : 'save_error' });
      throw error;
    }

    // Forwarding runs in the vacation's period, so it takes the dates along.
    const state = get();
    const fromDate = vacationUpdates.fromDate !== undefined ? vacationUpdates.fromDate : state.fromDate;
    const toDate = vacationUpdates.toDate !== undefined ? vacationUpdates.toDate : state.toDate;
    const period = { from: fromDate, until: toDate };

    let filtersError: VacationFiltersError | null = null;
    let filtersState: Partial<VacationStore> = {};
    if (needsSync && hasSieve(client, accountId)) {
      const enabled = vacationUpdates.isEnabled ?? state.isEnabled;
      let synced = false;
      let syncError: unknown;
      try {
        await syncVacationWithFilters(client, enabled, accountId, forwardSettings, audience, period, lastActive);
        synced = true;
      } catch (error) {
        debug.error('Failed to keep filters active next to the vacation response:', error);
        syncError = error;
        // Forwarding that is or was on may now not run, or still run; an
        // auto-reply meant for some senders may go to everyone, or the other
        // way round.
        if (forwardSettings?.enabled || state.forward?.enabled || audience || state.audience) {
          filtersError = new VacationFiltersError(error);
        }
      }
      // What the filters script holds now, and whether it runs. After a
      // failed save the card keeps what the user set, to save it again.
      const filters = await readVacationFilters(client, accountId).catch(() => null);
      if (!enabled && (filters?.stalwartVacation?.isActive || (before.isEnabled && !filters && syncError !== undefined))) {
        set(superseded()
          ? { isSaving: false }
          : { isSaving: false, error: syncError instanceof Error ? syncError.message : 'save_error' });
        throw syncError ?? new Error('The previous vacation script is still active');
      }
      if (filters) {
        filtersState = synced ? fromFilters(filters, enabled, period) : { notRunning: notRunning(filters, enabled, period) };
      } else if (synced) {
        filtersState = {
          ...(forwardSettings !== undefined
            ? { forward: forwardSettings && withVacationPeriod(forwardSettings, period) }
            : {}),
          ...(audience !== undefined ? { audience } : {}),
          notRunning: false,
        };
      }
    }

    set((current) => (superseded()
      ? { ...current, isSaving: false }
      : { ...current, ...vacationUpdates, ...filtersState, replyOnlyInScript: null, isSaving: false }));
    // The reply itself is saved even when its filters part failed.
    void vacationHooks.onVacationUpdate.emit(next);
    vacationReplySaved(client, accountId, before, { isEnabled: next.isEnabled, fromDate: next.fromDate, toDate: next.toDate, subject: next.subject });
    if (filtersError) throw filtersError;
    return true;
  },

  setSupported: (supported) => set({ isSupported: supported }),

  clearState: () => {
    loadGeneration++;
    set({
      isEnabled: false,
      fromDate: null,
      toDate: null,
      subject: '',
      textBody: '',
      htmlBody: null,
      forward: null,
      forwardAvailable: false,
      audience: null,
      audienceAvailable: false,
      notRunning: false,
      forwardUnknown: false,
      otherForwards: 0,
      filtersOff: false,
      replyOnlyInScript: null,
      isLoading: false,
      isSaving: false,
      error: null,
      isSupported: false,
    });
  },
}));

registerAccountStore('vacation', {
  // What the sidebar banner shows, which goes by the reply's period.
  snapshot: () => {
    const s = useVacationStore.getState();
    return {
      isEnabled: s.isEnabled,
      isSupported: s.isSupported,
      fromDate: s.fromDate,
      toDate: s.toDate,
    };
  },
  restore: (snapshot) => useVacationStore.setState(snapshot),
  clear: () => useVacationStore.getState().clearState(),
  initFeature: (client, background) => {
    const vacationStore = useVacationStore.getState();
    if (client.supportsVacationResponse()) {
      vacationStore.setSupported(true);
      vacationStore.fetchVacationResponse(client, undefined, { background }).catch((err) => debug.error('Failed to fetch vacation response:', err));
    } else {
      vacationStore.setSupported(false);
    }
  },
});
