import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiErr, getPlanB, type PlanBTrain, type TripView } from '../lib/api';
import { useI18n, type Key } from '../lib/i18n';
import { formatDur, formatWhen } from '../lib/time';
import { stn } from '../lib/ui';
import { Icon } from './Icon';
import { Rich } from './Rich';

/** Later trains for a trip: undefined while loading, an ApiErr when they could not be read. */
export function usePlanB(tripId: string) {
  const [trains, setTrains] = useState<PlanBTrain[] | ApiErr>();
  const [tries, setTries] = useState(0);
  useEffect(() => {
    const ac = new AbortController();
    setTrains(undefined);
    getPlanB(tripId, ac.signal).then(
      (r) => setTrains(r.alternatives),
      (e) => !ac.signal.aborted && setTrains(e instanceof ApiErr ? e : new ApiErr('INTERNAL', String(e))),
    );
    return () => ac.abort();
  }, [tripId, tries]);
  return { trains, retry: useCallback(() => setTries((n) => n + 1), []) };
}

export function PlanBCard({ train: p, finalStn, now, heading: H = 'h3' }: { train: PlanBTrain; finalStn: string; now: number; heading?: 'h2' | 'h3' }) {
  const { t, lang } = useI18n();
  const when = (iso: string) => formatWhen(iso, lang, new Date(now));
  return (
    <article className="option num">
      <div className="head">
        <span className="tile" data-tone="ok"><Icon name="train" /></span>
        <H>
          {p.trainNo} {p.trainName}
        </H>
      </div>
      <div className="times">
        <p><Rich text={t('planb_leaves', { stn: `${p.fromName} (${p.fromStn})`, when: when(p.dep) })} /></p>
        <p><Rich text={t('planb_arrives', { stn: finalStn, when: when(p.arrFinal) })} /></p>
      </div>
      {p.move && <p>{t(p.move.mode === 'walk' ? 'planb_walk' : 'planb_move', { mode: t(`mode_${p.move.mode}` as Key), stn: p.fromName, min: p.move.min })}</p>}
      <p className="badge" data-tone={p.delayMin === null ? undefined : p.delayMin > 0 ? 'tight' : 'ok'}>{p.delayMin === null ? t('planb_sched') : p.delayMin > 0 ? t('planb_late', { dur: formatDur(p.delayMin, lang) }) : t('tl_on_time')}</p>
      <a className="btn btn-small" href={p.irctcUrl} target="_blank" rel="noopener noreferrer" aria-label={`${t('planb_seats')}: ${p.trainNo}`}>
        {t('planb_seats')}
        <Icon name="external" />
      </a>
    </article>
  );
}

/** S5 preview: the next train only, and a way to the rest. */
export function PlanBPreview({ view, now }: { view: TripView; now: number }) {
  const { t } = useI18n();
  const { trains } = usePlanB(view.tripId);
  const list = Array.isArray(trains) ? trains : [];
  return (
    <section className="plan-b" aria-labelledby="plan-b" aria-busy={!trains}>
      <h2 id="plan-b">{t('planb_next')}</h2>
      {!trains && <div className="sk sk-card" />}
      {trains instanceof ApiErr && <p>{t('planb_error')}</p>}
      {list[0] && <PlanBCard train={list[0]} finalStn={stn(view.legs[1].toStn, view.names)} now={now} />}
      {Array.isArray(trains) && !list.length ? (
        <p>{t('planb_none')}</p>
      ) : list.length === 1 ? null : (
        <Link to={`/t/${view.tripId}/plan-b`} className="btn btn-quiet">
          {t('planb_all')}
        </Link>
      )}
    </section>
  );
}
