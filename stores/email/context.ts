import { createContext } from "react";
import type { StoreApi } from "zustand";
import type { EmailStore } from "@/stores/email/types";

/** The mail store of the tab around a component. Null in the Mail tab and in the other layouts: the main one. */
export const EmailStoreContext = createContext<StoreApi<EmailStore> | null>(null);
