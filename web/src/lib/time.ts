import type { Lang } from './i18n';

const TZ = 'Asia/Kolkata';
const loc = (lang: Lang) => (lang === 'hi' ? 'hi-IN' : 'en-IN');
// Non-breaking spaces keep "11:25 pm" and "Sun, 20 Dec" on one line.
const nb = (s: string) => s.replace(/\s/g, '\u00a0');

// Clock time in IST, 12-hour: "9:12 pm" (en) or "रात 9:12" (hi).
export function formatTime(iso: string, lang: Lang): string {
  const opts: Intl.DateTimeFormatOptions =
    lang === 'hi'
      ? { timeZone: TZ, hour: 'numeric', minute: '2-digit', dayPeriod: 'short' }
      : { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true };
  return nb(new Intl.DateTimeFormat(loc(lang), opts).format(new Date(iso)).toLowerCase());
}

/** IST calendar date of an instant, as YYYY-MM-DD. */
export const istDate = (d: Date | string = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(d));

export function addDays(ymd: string, n: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** "Sat, 19 Dec" (en) / "शनि, 19 दिस॰" (hi) for a YYYY-MM-DD date. */
export const formatDate = (ymd: string, lang: Lang) =>
  nb(new Intl.DateTimeFormat(loc(lang), { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(`${ymd}T00:00:00Z`)));

/** Time, plus the day when it isn't today in IST: "6:40 am, Sat, 19 Dec". */
export function formatWhen(iso: string, lang: Lang, now = new Date()): string {
  const day = istDate(iso);
  return day === istDate(now) ? formatTime(iso, lang) : `${formatTime(iso, lang)}, ${formatDate(day, lang)}`;
}

/** "45 min", "2 hr 5 min" (en) / "45 मिनट", "2 घंटे 5 मिनट" (hi). */
export function formatDur(min: number, lang: Lang): string {
  const m = Math.round(Math.abs(min));
  const h = Math.floor(m / 60);
  const r = m % 60;
  const [hr, mn] = lang === 'hi' ? [h === 1 ? 'घंटा' : 'घंटे', 'मिनट'] : ['hr', 'min'];
  if (!h) return `${r} ${mn}`;
  return r ? `${h} ${hr} ${r} ${mn}` : `${h} ${hr}`;
}
