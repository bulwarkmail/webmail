// Area c of the assistant's host APIs, host side (see README.md): answering
// invitations, deleting events with undo, filter rules, batches of
// messages, the out-of-office's forward and changing settings.
//
// Three existing calls are taken over here and keep their permission:
// calendar.deleteEvent now also returns an undo token, vacation.get also
// says whether the out-of-office forwards mail, and vacation.set refuses,
// for every plugin, to switch the reply on while it forwards mail or while
// that can't be read.

import type { InstalledPlugin, Permission, VacationView } from '../../plugin-types';
import { WRITE_RATES, type ApiMethods } from '../api-method';
import { useAuthStore } from '@/stores/auth-store';
import { useVacationStore } from '@/stores/vacation-store';
import { doVacationGet, doVacationSet } from '../host-api-settings';
import { sessionClient } from '../host-api-input';
import { pluginHasPermission } from '../permissions';
import { doFiltersCreate, doFiltersList, doFiltersUndo } from './c.filters';
import { doEmailBatch, doEmailUndoBatch } from './c.batch';
import type { AreaHostFeaturesC, VacationForwardField } from './c.types';
import { isRecord } from '@/lib/is-record';

/**
 * Whether the out-of-office forwards mail while it is on: true, false, or
 * null when the account has filters but they couldn't be read.
 */
function forwardActive(): boolean | null {
  const state = useVacationStore.getState();
  if (state.forwardUnknown) return null;
  return state.forward?.enabled === true;
}

/** vacation.get, plus whether the out-of-office forwards mail while it is on. */
async function doVacationGetWithForward(): Promise<VacationView & VacationForwardField> {
  const view = await doVacationGet();
  return { ...view, forwardActive: forwardActive() };
}

/**
 * vacation.set as before, but no plugin may switch the reply on while the
 * out-of-office forwards mail to another address (set in Settings > Out of
 * office) or while that can't be read: switching it on would start sending
 * the user's mail elsewhere.
 */
async function doVacationSetGuarded(input: unknown): Promise<VacationView | null> {
  const method = 'vacation.set';
  if (isRecord(input) && input.isEnabled === true) {
    const client = sessionClient(method);
    await useVacationStore.getState().fetchVacationResponse(client);
    const forward = forwardActive();
    if (forward !== false) {
      throw new Error(forward === null
        ? `${method}: whether the out-of-office forwards mail can't be read right now, so it can't be switched on here; use Settings > Out of office`
        : `${method}: the out-of-office forwards mail to another address, so a plugin can't switch it on; use Settings > Out of office`);
    }
  }
  return doVacationSet(input);
}

// Loaded on first use: both reach the calendar store, which registers itself
// with the settings store on import. host-features imports this file, and
// every view that offers plugin slots imports host-features.
const calendar = () => import('./c.calendar');
const settings = () => import('./c.settings');

/** This area's methods, joined into the host's method list. */
export const METHODS: ApiMethods = {
  'calendar.respond': { permission: 'calendar:respond', rate: WRITE_RATES.invitationAnswers, run: async (_plugin, args) => (await calendar()).doCalendarRespond(args[0], args[1]) },
  'calendar.deleteEvent': { permission: 'calendar:write', rate: WRITE_RATES.calendar, run: async (plugin, args) => (await calendar()).doCalendarDeleteWithUndo(plugin.id, args[0]) },
  'calendar.undoDelete': { permission: 'calendar:write', rate: WRITE_RATES.calendar, run: async (plugin, args) => (await calendar()).doCalendarUndoDelete(plugin.id, args[0]) },
  'filters.list': { permission: 'filters:read', run: () => doFiltersList() },
  'filters.create': { permission: 'filters:write', rate: WRITE_RATES.filters, run: (plugin, args) => doFiltersCreate(plugin.id, args[0]) },
  'filters.undo': { permission: 'filters:write', run: (plugin, args) => doFiltersUndo(plugin.id, args[0]) },
  'email.batch': { permission: 'email:write', run: (plugin, args) => doEmailBatch(plugin.id, args[0]) },
  'email.undoBatch': { permission: 'email:write', run: (plugin, args) => doEmailUndoBatch(plugin.id, args[0]) },
  'vacation.get': { permission: 'vacation:read', run: () => doVacationGetWithForward() },
  'vacation.set': { permission: 'vacation:write', rate: WRITE_RATES.vacation, run: (_plugin, args) => doVacationSetGuarded(args[0]) },
  'app.describeSettings': { permission: 'settings:read', run: async (_plugin, args) => (await settings()).doDescribeSettings(args[0]) },
  'app.setSettings': { permission: 'settings:change', rate: WRITE_RATES.settings, run: async (plugin, args) => (await settings()).doSetSettings(plugin.id, args[0]) },
  'app.undoSettings': { permission: 'settings:change', run: async (plugin, args) => (await settings()).doUndoSettings(plugin.id, args[0]) },
};

/**
 * This area's flags in api.host.features, right now. For one plugin, the
 * calls behind a new optional permission count only once it was granted (a
 * plugin enabled before an update lacks them until turned off and on).
 */
export function features(plugin?: InstalledPlugin): AreaHostFeaturesC {
  const client = useAuthStore.getState().client;
  const granted = (permission: Permission) => !plugin || pluginHasPermission(plugin, permission);
  return {
    answerInvitation: granted('calendar:respond'),
    filterRules: client?.supportsSieve?.() === true,
    batchMail: true,
    changeSettings: granted('settings:change'),
  };
}
