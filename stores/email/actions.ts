import { createSelectionSlice } from "@/stores/email/slices/selection";
import { createSearchSlice } from "@/stores/email/slices/search";
import { createFlagsSlice } from "@/stores/email/slices/flags";
import { createMoveSlice } from "@/stores/email/slices/move";
import { createDeleteSlice } from "@/stores/email/slices/delete";
import { createArchiveSlice } from "@/stores/email/slices/archive";
import { createMailboxesSlice } from "@/stores/email/slices/mailboxes";
import { createRefreshSlice } from "@/stores/email/slices/refresh";
import { createListSlice } from "@/stores/email/slices/list";
import { createSendSlice } from "@/stores/email/slices/send";
import { createSpamSlice } from "@/stores/email/slices/spam";
import { createPushSlice } from "@/stores/email/slices/push";
import { createScheduledSlice } from "@/stores/email/slices/scheduled";
import { createUnifiedSlice } from "@/stores/email/slices/unified";
import { createThreadsSlice } from "@/stores/email/slices/threads";
import type { StoreGet, StoreSet } from "@/stores/email/types";

/** Every action of a mail store, over the state `get` and `set` reach. */
export function createEmailActions(set: StoreSet, get: StoreGet) {
  return {
    ...createListSlice(set, get),
    ...createRefreshSlice(set, get),
    ...createMailboxesSlice(set, get),
    ...createArchiveSlice(set, get),
    ...createDeleteSlice(set, get),
    ...createMoveSlice(set, get),
    ...createFlagsSlice(set, get),
    ...createSearchSlice(set, get),
    ...createSelectionSlice(set, get),
    ...createThreadsSlice(set, get),
    ...createUnifiedSlice(set, get),
    ...createScheduledSlice(set, get),
    ...createPushSlice(set, get),
    ...createSpamSlice(set, get),
    ...createSendSlice(set, get),
  };
}
