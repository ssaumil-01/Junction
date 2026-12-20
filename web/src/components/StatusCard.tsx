import type { State, TripView } from '../lib/api';
import { useI18n, type Key } from '../lib/i18n';
import { formatDur, formatTime } from '../lib/time';
import { Icon, type IconName } from './Icon';
import { Rich } from './Rich';

// APP_FLOW S5 status table. The icon and words carry the meaning; colour only repeats it.
export const STATE_ICON: Record<State, IconName> = {
  NOT_STARTED: 'clock', ON_TRACK: 'ok', TIGHT: 'tight', AT_RISK: 'warn', LIKELY_MISS: 'miss',
  MISSED: 'left', DONE: 'done', CANCELLED: 'ban', DIVERTED: 'divert', RESCHEDULED: 'calendar',
};
export const STATE_TONE: Record<State, 'ok' | 'tight' | 'risk' | 'idle'> = {
  NOT_STARTED: 'idle', ON_TRACK: 'ok', TIGHT: 'tight', AT_RISK: 'risk', LIKELY_MISS: 'risk',
  MISSED: 'risk', DONE: 'ok', CANCELLED: 'risk', DIVERTED: 'risk', RESCHEDULED: 'tight',
};
// Once a train has left, is cancelled or takes another route, the minutes between the two mean nothing.
const NO_GAP: State[] = ['MISSED', 'DONE', 'CANCELLED', 'DIVERTED'];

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
    // A range like "700–760 min" or "-30–90 min" is noise; show it only while it can be read at a glance.
    const range = s.state === 'ON_TRACK' && s.slackLowMin >= 0 && s.slackHighMin < 120;
    // The headline waits for two checks that agree; the sentence must match the minutes shown right now.
    const sentence = s.state === 'LIKELY_MISS' && s.slackMin >= 0 ? 'AT_RISK' : (s.state === 'AT_RISK' || s.state === 'TIGHT') && s.slackMin < 0 ? 'LIKELY_MISS' : s.state;
    const lineKey = (range ? 'line_ON_TRACK_range' : s.reason === 'CANCELLED_1' ? 'line_CANCELLED_1' : `line_${sentence}`) as Key;
    return { headline: t(`state_${s.state}` as Key, vars), line: t(lineKey, vars) };
  };
}

/** The time between the trains, split into what changing takes and what is left over (or missing). */
function Safety({ view: v }: { view: TripView }) {
  const { t, lang } = useI18n();
  const need = v.change.requiredTransferMin;
  const spare = Math.round(v.status.slackMin);
  const gap = need + spare;
  const dur = (m: number) => formatDur(m, lang);
  const parts: [string, number][] = spare >= 0 ? [['need', need], ['spare', Math.min(spare, need * 4)]] : [['need', gap], ['short', Math.min(-spare, need * 4)]];
  return (
    <div className="safety">
      <h2>{gap > 0 ? t('safety_gap', { dur: dur(gap) }) : t('safety_none')}</h2>
      <div className="safety-bar" aria-hidden="true">
        {parts.map(([part, min]) => min > 0 && <span key={part} data-part={part} style={{ flexGrow: min }} />)}
      </div>
      <p className="safety-key">
        <span>{t('safety_need', { dur: dur(need) })}</span> <strong>{t(spare >= 0 ? 'safety_spare' : 'safety_short', { dur: dur(spare) })}</strong>
      </p>
    </div>
  );
}

export function StatusCard({ view }: { view: TripView }) {
  const text = useStatusText()(view);
  const state = view.status.state;
  return (
    <section className="status" data-tone={STATE_TONE[state]} role="status" aria-live="polite">
      <div className="status-top">
        <Icon name={STATE_ICON[state]} />
        <h1>{text.headline}</h1>
      </div>
      <div className="status-body">
        <p>
          <Rich text={text.line} />
        </p>
        {!NO_GAP.includes(state) && <Safety view={view} />}
      </div>
    </section>
  );
}
