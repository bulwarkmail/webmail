import type { StoreApi } from 'zustand';
import type { CalendarStoreSet, CalendarStore } from '@/stores/calendar/types';

let store: StoreApi<CalendarStore>;

// Helpers that run after creation use the bound store, so none of the
// slices need to import the module that creates them.
export function bindCalendarStore(api: StoreApi<CalendarStore>) {
  store = api;
}

export const calendarState = () => store.getState();
export const setCalendarState: CalendarStoreSet = (partial) => store.setState(partial);
