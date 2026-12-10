/**
 * The admin sidebar's icons and group headings. A plain module (no
 * "use client"), so the admin shell and its page skeleton, which the server
 * renders, draw the same list.
 */
import {
  Activity,
  ArrowUpCircle,
  Building2,
  Calendar,
  HeartRateMonitor,
  LabelIcon,
  LayoutDashboard,
  LayoutTemplate,
  License,
  LogIn,
  Logs,
  Palette,
  Puzzle,
  Scale,
  Server,
  Share,
  Shield,
  Signature,
  Smartphone,
  Speakerphone,
  SpellCheck,
  Store,
  SwatchBook,
  Users,
  type AppIcon,
} from '@/components/icons';
import type { AdminPageId } from '@/lib/admin/admin-nav';

export const ADMIN_PAGE_ICONS: Record<AdminPageId, AppIcon> = {
  dashboard: LayoutDashboard,
  settings: Server,
  auth: LogIn,
  branding: Palette,
  policy: Scale,
  organisation: Building2,
  'org-signatures': Signature,
  'org-templates': LayoutTemplate,
  'org-security': Shield,
  'org-sharing': Share,
  'org-labels': LabelIcon,
  'org-proofreading': SpellCheck,
  'org-team-mailboxes': Users,
  'org-calendars': Calendar,
  'org-notices': Speakerphone,
  'org-devices': Smartphone,
  plugins: Puzzle,
  themes: SwatchBook,
  marketplace: Store,
  version: ArrowUpCircle,
  license: License,
  telemetry: Activity,
  monitoring: HeartRateMonitor,
  logs: Logs,
};

/** In sidebar order; `top` has no heading. */
export const ADMIN_GROUPS = ['top', 'organisation', 'extensions', 'system'] as const;
