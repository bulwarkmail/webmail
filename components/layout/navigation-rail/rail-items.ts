import type { Mail } from "@/components/icons";

/** The built-in apps, Settings and the admin console, as the rail and its host name them. */
export type RailItemId = 'mail' | 'calendar' | 'tasks' | 'contacts' | 'files' | 'settings' | 'admin';

export interface NavItem {
  id: string;
  icon: typeof Mail;
  labelKey: string;
  href: string;
  hidden?: boolean;
  badge?: number;
  /** Its number asks for attention: red also under a theme that recolours counts. */
  urgent?: boolean;
}

/** An entry of the rail that does not fit its height, as the More menu shows it (#1932). */
export interface MoreEntry {
  key: string;
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  /** Its count or mark, at the row's end. */
  badge?: string;
  /** It is the open page's entry. */
  current: boolean;
  /** Its badge is a count (not a state such as signed out): More shows a dot. */
  counted: boolean;
  open: () => void;
}
