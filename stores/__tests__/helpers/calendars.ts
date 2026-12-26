import type { Calendar } from '@/lib/jmap/types';

/** A calendar of the signed-in user's own, with every right on it. */
export const makeCalendar = (over: Partial<Calendar> = {}): Calendar =>
  ({
    id: 'c', name: 'Cal', color: null, sortOrder: 0, isSubscribed: true, isVisible: true,
    isDefault: false, includeInAvailability: 'all', timeZone: null, shareWith: null,
    myRights: {
      mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: true, mayWriteOwn: true,
      mayUpdatePrivate: true, mayRSVP: true, mayShare: true, mayDelete: true,
    },
    ...over,
  } as Calendar);
