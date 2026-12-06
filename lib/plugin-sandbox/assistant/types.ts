// The assistant's host API areas, merged: permissions and api.host.features
// flags (see README.md). Pure: plugin-types.ts imports this.

import { PERMISSIONS as B } from './b.types';
import { PERMISSIONS as C } from './c.types';
import { PERMISSIONS as D } from './d.types';
import { PERMISSIONS as F } from './f.types';
import { PERMISSIONS as G } from './g.types';
import { PERMISSIONS as K } from './k.types';
import { PERMISSIONS as L } from './l.types';
import type { AreaHostFeaturesB } from './b.types';
import type { AreaHostFeaturesC } from './c.types';
import type { AreaHostFeaturesD } from './d.types';
import type { AreaHostFeaturesF } from './f.types';
import type { AreaHostFeaturesG } from './g.types';
import type { AreaHostFeaturesK } from './k.types';
import type { AreaHostFeaturesL } from './l.types';

export const ASSISTANT_PERMISSIONS = [...B, ...C, ...D, ...F, ...G, ...K, ...L] as const;

export interface AssistantHostFeatures extends AreaHostFeaturesB, AreaHostFeaturesC, AreaHostFeaturesD, AreaHostFeaturesF, AreaHostFeaturesG, AreaHostFeaturesK, AreaHostFeaturesL {}
