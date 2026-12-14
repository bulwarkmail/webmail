// Area f of the assistant's host APIs, host side (see README.md).
//
// Area f adds no methods: the app-side-panel slot (plugin-slot-catalog.ts,
// gated by ui:side-panel) and its panel requests (panel-requests.ts) are
// the whole host side, mounted by components/plugins/app-side-panel.tsx.

import type { InstalledPlugin } from '../../plugin-types';
import type { ApiMethods } from '../api-method';
import { mayOfferSlot } from '../permissions';
import type { AreaHostFeaturesF } from './f.types';

/** This area's methods, joined into the host's method list. */
export const METHODS: ApiMethods = {};

/**
 * This area's flags in api.host.features, right now. For one plugin,
 * sidePanel says whether it may show the panel (ui:side-panel granted; a
 * plugin enabled before an update that added it lacks it until turned off
 * and on), so it can tell the user instead of offering a switch that does
 * nothing.
 */
export function features(plugin?: InstalledPlugin): AreaHostFeaturesF {
  return { sidePanel: plugin ? mayOfferSlot(plugin, 'app-side-panel') : true };
}
