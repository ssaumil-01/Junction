import type { State, TripView } from '../lib/api';
import { useI18n, type Key } from '../lib/i18n';
import { formatDur, formatTime } from '../lib/time';

// APP_FLOW S5 status table. The icon and words carry the meaning; colour only repeats it.
export const STATE_ICON: Record<State, string> = {
  NOT_STARTED: '🕓', ON_TRACK: '✅', TIGHT: '🟡', AT_RISK: '⚠️', LIKELY_MISS: '❌',
  MISSED: '⛔', DONE: '🎉', CANCELLED: '🚫', DIVERTED: '↪️', RESCHEDULED: '🕒',
};
export const STATE_TONE: Record<State, 'ok' | 'tight' | 'risk' | 'idle'> = {
  NOT_STARTED: 'idle', ON_TRACK: 'ok', TIGHT: 'tight', AT_RISK: 'risk', LIKELY_MISS: 'risk',
  MISSED: 'risk', DONE: 'ok', CANCELLED: 'risk', DIVERTED: 'risk', RESCHEDULED: 'tight',
};

/** The train a CANCELLED / DIVERTED / RESCHEDULED headline is about. */
export function affectedTrain(v: TripView): string {
  const r = v.status.reason;
  return r === 'CANCELLED_2' || r === 'DIVERTED_2' || r === 'RESCHEDULED_2' ? v.legs[1].trainNo : v.legs[0].trainNo;
}

export function useStatusText() {
  const { t, lang } = useI18n();
  return (v: TripView) => {
    const s = v.status;
    const leg = v.legs[affectedTrain(v) === v.legs[1].trainNo ? 1 : 0];
    const vars = {
      slack: formatDur(s.slackMin, lang),
      low: Math.round(s.slackLowMin),
      high: Math.round(s.slackHighMin),
      stn: v.names[v.change.arriveStn] ?? v.change.arriveStn,
      d1: formatDur(v.legs[0].delayMin, lang),
      no: affectedTrain(v),
      time: formatTime(v.legs[1].etd, lang),
      stops: (s.skips ?? [leg.toStn]).map((c) => v.names[c] ?? c).join(t('or')),
    };
    if (s.state === 'MISSED') vars.stn = v.names[v.legs[1].toStn] ?? v.legs[1].toStn;
    if (s.unchecked) return { headline: t('state_unchecked'), line: t('line_unchecked', vars) };
    // A range like "700–760 min" is noise; show it only while it is short enough to read at a glance.
    const lineKey = (s.state === 'ON_TRACK' && s.slackHighMin < 120 ? 'line_ON_TRACK_range' : s.reason === 'CANCELLED_1' ? 'line_CANCELLED_1' : `line_${s.state}`) as Key;
    return { headline: t(`state_${s.state}` as Key, vars), line: t(lineKey, vars) };
  };
}

export function StatusCard({ view }: { view: TripView }) {
  const text = useStatusText()(view);
  const state = view.status.state;
  return (
    <section className="status" data-tone={STATE_TONE[state]} role="status" aria-live="polite">
      <span className="icon" aria-hidden="true">
        {STATE_ICON[state]}
      </span>
      <h1>{text.headline}</h1>
      <p>{text.line}</p>
    </section>
  );
}
