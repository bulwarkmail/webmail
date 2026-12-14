// The assistant's host API areas, merged, host side (see README.md).

import type { InstalledPlugin } from '../../plugin-types';
import type { ApiMethods } from '../api-method';
import * as b from './b';
import * as c from './c';
import * as d from './d';
import * as f from './f';
import * as g from './g';
import * as k from './k';
import * as l from './l';
import type { AssistantHostFeatures } from './types';

const AREAS = [b, c, d, f, g, k, l];

/** Every area's method table, joined into the host's method list. */
export const ASSISTANT_METHOD_TABLES: readonly ApiMethods[] = AREAS.map((a) => a.METHODS);

/**
 * Every area's api.host.features flags, right now; with `plugin`, as that
 * plugin's frames see them (a flag may depend on what it was granted).
 */
export function assistantFeatures(plugin?: InstalledPlugin): AssistantHostFeatures {
  return Object.assign({}, ...AREAS.map((a) => (a.features as (p?: InstalledPlugin) => object)(plugin)));
}
