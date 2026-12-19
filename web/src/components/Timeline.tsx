import type { TripView } from '../lib/api';
import { useI18n, type Key } from '../lib/i18n';
import { formatDur, formatTime, formatWhen } from '../lib/time';
import { stn } from '../lib/ui';

type Stage = 0 | 1 | 2; // train 1 → change → train 2

/** Which part of the journey is happening now; that row is drawn larger (the "handover" layout). */
export function activeStage(v: TripView, now = Date.now()): Stage {
  if (now < Date.parse(v.legs[0].eta)) return 0;
  if (now < Date.parse(v.legs[1].etd)) return 1;
  return 2;
}

function Delay({ min, started, off }: { min: number; started: boolean; off: Key | null }) {
  const { t, lang } = useI18n();
  if (!started || off) return null; // before the trains run there is no delay to report yet
  return <> · {min > 0 ? <strong className="late">{t('tl_late', { dur: formatDur(min, lang) })}</strong> : t('tl_on_time')}</>;
}

export function Timeline({ view: v, now = Date.now() }: { view: TripView; now?: number }) {
  const { t, lang } = useI18n();
  const [l1, l2] = v.legs;
  const stage = activeStage(v, now);
  const started = v.status.state !== 'NOT_STARTED';
  // A cancelled or diverted train has no arrival or departure to promise.
  const off = (n: 1 | 2): Key | null => (v.status.reason === `CANCELLED_${n}` ? 'tl_cancelled' : v.status.reason === `DIVERTED_${n}` ? 'tl_diverted' : null);
  const [off1, off2] = [off(1), off(2)];
  const row = (i: Stage) => ({ className: 'tl-row', 'data-active': stage === i ? 'true' : undefined, 'aria-current': stage === i ? ('step' as const) : undefined });
  const ntes = (no: string, url: string) => (
    <div className="tl-ntes">
      <a className="btn btn-small" href={url} target="_blank" rel="noopener noreferrer">
        {t('ntes_btn', { no })}
      </a>
      <p className="hint">{t('ntes_help', { no })}</p>
    </div>
  );

  return (
    <section aria-label={t('tl_label')}>
      <ol className="timeline">
        <li {...row(0)}>
          <h2>{t('tl_train', { n: 1, no: l1.trainNo, name: l1.trainName })}</h2>
          <p className={off1 ? 'tl-main late' : 'tl-main'}>{off1 ? t(off1) : t('tl_arrives', { stn: stn(l1.toStn, v.names), when: formatWhen(l1.eta, lang, new Date(now)) })}</p>
          <p className="tl-sub">
            {t('tl_sched', { time: formatTime(l1.schedArr, lang) })}
            <Delay min={l1.delayMin} started={started} off={off1} />
          </p>
          {ntes(l1.trainNo, l1.ntesUrl)}
        </li>
        <li {...row(1)} data-kind="change">
          <h2>{t('tl_change')}</h2>
          <p className="tl-main">{t('tl_need', { dur: formatDur(v.change.requiredTransferMin, lang) })}</p>
          <p className="tl-sub">
            {v.change.sameStation ? t('tl_same') : t('tl_move', { mode: t(`mode_${v.change.mode}` as Key), stn: stn(v.change.departStn, v.names) })}
          </p>
        </li>
        <li {...row(2)}>
          <h2>{t('tl_train', { n: 2, no: l2.trainNo, name: l2.trainName })}</h2>
          <p className={off2 ? 'tl-main late' : 'tl-main'}>{off2 ? t(off2) : t('tl_leaves', { stn: stn(l2.fromStn, v.names), when: formatWhen(l2.etd, lang, new Date(now)) })}</p>
          <p className="tl-sub">
            {t('tl_sched', { time: formatTime(l2.schedDep, lang) })}
            <Delay min={l2.delayMin} started={started} off={off2} />
          </p>
          {ntes(l2.trainNo, l2.ntesUrl)}
        </li>
      </ol>
    </section>
  );
}
