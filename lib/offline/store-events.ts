/** The store's events, for the parts of the page that aren't offline mode itself. */

import type { StoreEvent } from '@/lib/store/area';
import { createListeners } from '@/lib/listeners';

const listeners = createListeners<[event: StoreEvent]>();

export const addStoreEventListener = listeners.subscribe;
export const emitStoreEvent = listeners.notify;
