/**
 * How long ago an ISO time was, as the admin status rows say it: "just now",
 * "5 min ago", "3 hours ago", "2 days ago". A time still ahead is shown as
 * it is; none at all is "never". The admin area is English-only.
 */
export function timeAgo(iso: string | null): string {
  if (!iso) return 'never';
  const d = Date.now() - new Date(iso).getTime();
  if (d < 0) return new Date(iso).toLocaleString();
  const m = Math.floor(d / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} hours ago`;
  return `${Math.floor(h / 24)} days ago`;
}

/** When a scheduled run goes out; a time already past means it is due. */
export function nextRun(iso: string | null): string {
  if (!iso) return '-';
  const at = new Date(iso);
  return at.getTime() <= Date.now() ? 'Due now' : at.toLocaleString();
}
