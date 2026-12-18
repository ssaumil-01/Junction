import type { Lang } from './i18n';

// Clock time in IST, 12-hour: "9:12 pm" (en) or "रात 9:12" (hi).
export function formatTime(iso: string, lang: Lang): string {
  const opts: Intl.DateTimeFormatOptions =
    lang === 'hi'
      ? { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', dayPeriod: 'short' }
      : { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true };
  return new Intl.DateTimeFormat(lang === 'hi' ? 'hi-IN' : 'en-IN', opts).format(new Date(iso)).toLowerCase();
}
