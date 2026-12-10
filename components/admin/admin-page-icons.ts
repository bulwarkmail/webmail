/**
 * The admin sidebar's icons and group headings. A plain module (no
 * "use client"), so the admin shell and its page skeleton, which the server
 * renders, draw the same list.
 */
import {
  Activity,
  ArrowUpCircle,
  Bell,
  Building2,
  Certificate,
  HeartRateMonitor,
  LayoutDashboard,
  LayoutTemplate,
  Palette,
  Puzzle,
  Scale,
  ScrollText,
  Server,
  Share2,
  Shield,
  ShieldCheck,
  Smartphone,
  Store,
  SwatchBook,
  SpellCheck,
  Users,
  type AppIcon, Calendar, LabelIcon, Signature,
} from '@/components/icons';
import type { AdminPageId } from '@/lib/admin/admin-nav';

export const ADMIN_PAGE_ICONS: Record<AdminPageId, AppIcon> = {
  dashboard: LayoutDashboard,
  settings: Server,
  auth: Shield,
  branding: Palette,
  policy: Scale,
  organisation: Building2,
  'org-signatures': Signature,
  'org-templates': LayoutTemplate,
  'org-security': ShieldCheck,
  'org-sharing': Share2,
  'org-labels': LabelIcon,
  'org-proofreading': SpellCheck,
  'org-team-mailboxes': Users,
  'org-calendars': Calendar,
  'org-notices': Bell,
  'org-devices': Smartphone,
  plugins: Puzzle,
  themes: SwatchBook,
  marketplace: Store,
  version: ArrowUpCircle,
  license: Certificate,
  telemetry: Activity,
  monitoring: HeartRateMonitor,
  logs: ScrollText,
};

/** In sidebar order; `top` has no heading. */
export const ADMIN_GROUPS = ['top', 'organisation', 'extensions', 'system'] as const;
