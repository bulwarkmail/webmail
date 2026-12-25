/** The words of the times: admin.time in the catalog, in the admin's language. */
export type Translate = (key: string, values?: { count: number }) => string;

/**
 * How long ago an ISO time was, as the admin status rows say it: "just now",
 * "5 min ago", "3 hours ago", "2 days ago". A time still ahead is shown as
 * it is; none at all is "never".
 */
export function timeAgo(iso: string | null, t: Translate): string {
  if (!iso) return t('never');
  const d = Date.now() - new Date(iso).getTime();
  if (d < 0) return new Date(iso).toLocaleString();
  const m = Math.floor(d / 60000);
  if (m < 1) return t('just_now');
  if (m < 60) return t('minutes_ago', { count: m });
  const h = Math.floor(m / 60);
  if (h < 48) return t('hours_ago', { count: h });
  return t('days_ago', { count: Math.floor(h / 24) });
}

/** When a scheduled run goes out; a time already past means it is due. */
export function nextRun(iso: string | null, t: Translate): string {
  if (!iso) return '-';
  const at = new Date(iso);
  return at.getTime() <= Date.now() ? t('due_now') : at.toLocaleString();
}
