// The sandbox bridge as a chunk, fetched once for every slot that asks: it comes
// with the plugin runtime (stores/plugin-store.ts), so this mostly picks it up.

import { loadOnce } from '../load-once';

export const loadHostBridge = loadOnce(() => import('./host-bridge'));
