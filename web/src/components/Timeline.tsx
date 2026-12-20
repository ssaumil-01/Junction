import type { ReactNode } from 'react';
import type { TripView } from '../lib/api';
import { useI18n, type Key } from '../lib/i18n';
import { formatDate, formatDur, formatTime, istDate } from '../lib/time';
import { Icon, type IconName } from './Icon';
import { Rich } from './Rich';

type Stage = 0 | 1 | 2; // train 1 → change → train 2

/** Which part of the journey is happening now; that part is drawn larger. */
export function activeStage(v: TripView, now = Date.now()): Stage {
  if (now < Date.parse(v.legs[0].eta)) return 0;
  if (now < Date.parse(v.legs[1].etd)) return 1;
  return 2;
}

/** The whole journey on one track: station, train 1, change, train 2, station, with a time for each. */
export function Timeline({ view: v, now = Date.now() }: { view: TripView; now?: number }) {
  const { t, lang } = useI18n();
  const [l1, l2] = v.legs;
  const stage = activeStage(v, now);
  const started = v.status.state !== 'NOT_STARTED';
  // A cancelled or diverted train has no arrival or departure to promise.
  const off = (n: 1 | 2): Key | null => (v.status.reason === `CANCELLED_${n}` ? 'tl_cancelled' : v.status.reason === `DIVERTED_${n}` ? 'tl_diverted' : null);
  const [off1, off2] = [off(1), off(2)];
  const gap = v.change.requiredTransferMin + Math.round(v.status.slackMin);

  // In the narrow time column a date or a Hindi time may wrap between words, never inside one.
  const loose = (s: string) => s.replace(/\u00a0/g, lang === 'hi' ? ' ' : '\u00a0');
  let shownDay = istDate(new Date(now)); // a date is written only where the day changes
  const stop = (verb: Key, code: string, at: string | undefined, sched: string | undefined, isOff: Key | null, growing = false) => {
    const moved = !!at && !!sched && !isOff && Date.parse(at) !== Date.parse(sched);
    const shown = isOff ? sched : at;
    const day = shown && istDate(shown) !== shownDay ? (shownDay = istDate(shown)) : null;
    return (
      <li>
        <p className="when">
          {shown && <strong className={moved && at > sched ? 'late' : undefined}>{isOff ? <s>{loose(formatTime(shown, lang))}</s> : loose(formatTime(shown, lang))}</strong>}
          {day && <span className="hint">{formatDate(day, lang).replace(/\u00a0/g, ' ')}</span>}
        </p>
        <span className="node" aria-hidden="true" />
        <div className="body">
          <span className="hint">{t(verb)}</span>
          <strong>{v.names[code] ? `${v.names[code]} (${code})` : code}</strong>
          {moved && <span className="hint">{t('tl_sched', { time: formatTime(sched, lang) })}</span>}
          {growing && moved && <span className="hint">{t('tl_growing')}</span>}
        </div>
      </li>
    );
  };
  const part = (i: Stage, kind: 'train' | 'change', icon: IconName, body: ReactNode) => (
    <li data-kind={kind} data-active={stage === i ? 'true' : undefined} aria-current={stage === i ? 'step' : undefined}>
      <span className="mini" aria-hidden="true">
        <Icon name={icon} />
      </span>
      <div className="body">{body}</div>
    </li>
  );
  const train = (l: TripView['legs'][number], offKey: Key | null) => (
    <>
      <h3>
        {l.trainNo} {l.trainName}
      </h3>
      {/* Before the trains run there is no delay to report yet. */}
      {offKey ? (
        <span className="badge" data-tone="risk">{t(offKey)}</span>
      ) : started && l.delayMin > 0 ? (
        <span className="badge" data-tone="tight">{t('tl_late', { dur: formatDur(l.delayMin, lang) })}</span>
      ) : (
        started && <span className="badge" data-tone="ok">{t('tl_on_time')}</span>
      )}
      <div>
        <a className="link" href={l.ntesUrl} target="_blank" rel="noopener noreferrer">
          {t('ntes_btn', { no: l.trainNo })}
          <Icon name="external" />
        </a>
        <p className="hint">{t('ntes_help', { no: l.trainNo })}</p>
      </div>
    </>
  );
  const move: IconName = v.change.sameStation || v.change.mode === 'walk' ? 'walk' : v.change.mode === 'cab' ? 'cab' : 'train';

  return (
    <section className="card journey" aria-labelledby="journey">
      <h2 id="journey">{t('tl_label')}</h2>
      <ol className="line">
        {stop('tl_leaves', l1.fromStn, l1.schedDep, l1.schedDep, off1)}
        {part(0, 'train', 'train', train(l1, off1))}
        {/* Our estimate adds to the delay RailRadar expects while that delay is growing. */}
        {stop('tl_arrives', l1.toStn, l1.eta, l1.schedArr, off1, Date.parse(l1.eta) - Date.parse(l1.schedArr) > (l1.delayMin + 1) * 60_000)}
        {part(
          1, 'change', move,
          <>
            <h3>{t('tl_change')}</h3>
            <p>
              <Rich text={t('tl_need', { dur: formatDur(v.change.requiredTransferMin, lang) })} />{' '}
              {!off1 && !off2 && gap > 0 && <Rich text={t('tl_gap', { dur: formatDur(gap, lang) })} />}
            </p>
            <p className="hint">
              {v.change.sameStation ? t('tl_same') : t('tl_move', { mode: t(`mode_${v.change.mode}` as Key), stn: v.names[v.change.departStn] ?? v.change.departStn })}
            </p>
          </>,
        )}
        {stop('tl_leaves', l2.fromStn, l2.etd, l2.schedDep, off2)}
        {part(2, 'train', 'train', train(l2, off2))}
        {stop('tl_arrives', l2.toStn, l2.etaFinal, l2.schedArr, off2)}
      </ol>
    </section>
  );
}
