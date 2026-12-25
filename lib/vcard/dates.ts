import type { AnniversaryDate, PartialDate } from "@/lib/jmap/types";

// Convert RFC 9553 AnniversaryDate (PartialDate|Timestamp|string) to a vCard
// 4.0 date, which uses the ISO 8601 basic format (RFC 6350 §4.3.1): 19850412,
// --0412, 1985-04, 1985, --04, ---12. Empty when there is nothing to write.
export function anniversaryDateToVcardString(date: AnniversaryDate): string {
  if (typeof date === 'string') return date;
  if (date && typeof date === 'object') {
    if ('@type' in date && date['@type'] === 'Timestamp' && 'utc' in date) {
      return (date as { utc: string }).utc.split('T')[0].replace(/-/g, '');
    }
    const pd = date as PartialDate;
    if (pd.year && pd.month && pd.day) {
      return `${String(pd.year).padStart(4, '0')}${String(pd.month).padStart(2, '0')}${String(pd.day).padStart(2, '0')}`;
    }
    if (pd.month && pd.day) {
      return `--${String(pd.month).padStart(2, '0')}${String(pd.day).padStart(2, '0')}`;
    }
    if (pd.year && pd.month) {
      return `${String(pd.year).padStart(4, '0')}-${String(pd.month).padStart(2, '0')}`;
    }
    if (pd.year) return String(pd.year).padStart(4, '0');
    if (pd.month) return `--${String(pd.month).padStart(2, '0')}`;
    if (pd.day) return `---${String(pd.day).padStart(2, '0')}`;
  }
  return '';
}

// Parse a vCard DATE / DATE-AND-OR-TIME value (RFC 6350 §4.3) into an
// RFC 9553 PartialDate.
//
// JSContact requires Anniversary.date to be a structured PartialDate (or
// Timestamp) object; a bare vCard string is not a valid value, so Stalwart
// drops the whole anniversary and imported BDAYs vanished (#224). Every
// anniversary we import therefore has to go through here.
//
// Accepts the basic and extended forms of: YYYYMMDD, YYYY-MM-DD, YYYY-MM,
// YYYY, --MMDD, --MM-DD, --MM and ---DD, with an optional trailing time
// component (e.g. "19850412T232050Z") which is discarded.
export function parseVcardDate(value: string, params: Record<string, string>): PartialDate | undefined {
  // VALUE=text carries free-form prose ("circa 1800") that has no structured
  // equivalent - better to drop it than to emit an invalid date.
  if (params.VALUE?.toLowerCase() === "text") return undefined;

  const datePart = value.trim().split(/[T ]/)[0];
  if (!datePart) return undefined;

  const mk = (year?: number, month?: number, day?: number): PartialDate | undefined => {
    if (month !== undefined && (month < 1 || month > 12)) return undefined;
    if (day !== undefined && (day < 1 || day > 31)) return undefined;
    const pd: PartialDate = {};
    if (year !== undefined) pd.year = year;
    if (month !== undefined) pd.month = month;
    if (day !== undefined) pd.day = day;
    return Object.keys(pd).length > 0 ? pd : undefined;
  };
  const n = (s: string | undefined) => (s === undefined ? undefined : parseInt(s, 10));

  // Reduced-accuracy forms first: "---DD" before "--MM" so the day-only form
  // isn't mis-read as a month.
  let m = datePart.match(/^---(\d{2})$/);
  if (m) return mk(undefined, undefined, n(m[1]));
  m = datePart.match(/^--(\d{2})-?(\d{2})$/);
  if (m) return mk(undefined, n(m[1]), n(m[2]));
  m = datePart.match(/^--(\d{2})$/);
  if (m) return mk(undefined, n(m[1]));
  m = datePart.match(/^(\d{4})-?(\d{2})-?(\d{2})$/);
  if (m) return mk(n(m[1]), n(m[2]), n(m[3]));
  m = datePart.match(/^(\d{4})-(\d{2})$/);
  if (m) return mk(n(m[1]), n(m[2]));
  m = datePart.match(/^(\d{4})$/);
  if (m) return mk(n(m[1]));
  return undefined;
}
