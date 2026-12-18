import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { AlertsSwitch } from '../components/AlertsSwitch';
import { EmailAlerts } from '../components/EmailAlerts';
import { StatusCard } from '../components/StatusCard';
import { Timeline } from '../components/Timeline';
import { ApiErr, getTrip, type TripView } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { cacheView, cachedView, flushDeletes, forgetTrip, markDelete, ownerToken, saveOwner, unmarkDelete } from '../lib/store';
import { formatDur, formatWhen } from '../lib/time';
import { stn, useGo, useToast } from '../lib/ui';

const POLL_MS = 60_000;
const UNDO_MS = 5_000;
const FINAL = ['DONE', 'MISSED', 'CANCELLED'];

/** Moves the owner token from "#k=..." into storage and out of the address bar (APP_FLOW §1). */
function takeTokenFromHash(id: string) {
  const k = /^#k=([A-Za-z0-9_-]{16,128})$/.exec(window.location.hash)?.[1];
  if (!k) return;
  saveOwner(id, k);
  history.replaceState(history.state, '', window.location.pathname + window.location.search);
}

type Load = { view: TripView | null; gone: boolean; offline: boolean };

/** S5 status (owner) and S8 family view. Shows the saved copy at once, then refreshes every minute. */
export function Trip() {
  const { tripId = '' } = useParams();
  const { t, lang } = useI18n();
  const go = useGo();
  const toast = useToast();
  const [load, setLoad] = useState<Load>(() => {
    takeTokenFromHash(tripId);
    return { view: cachedView(tripId), gone: false, offline: false };
  });
  const [now, setNow] = useState(Date.now);

  const refresh = useCallback(
    (signal?: AbortSignal) =>
      getTrip(tripId, ownerToken(tripId), signal)
        .then((view) => {
          cacheView(view);
          setLoad({ view, gone: false, offline: false });
        })
        .catch((e: unknown) => {
          if (signal?.aborted) return;
          if (e instanceof ApiErr && e.status === 404) {
            forgetTrip(tripId);
            setLoad({ view: null, gone: true, offline: false });
          } else setLoad((l) => ({ ...l, offline: e instanceof ApiErr && e.code === 'OFFLINE' }));
        }),
    [tripId],
  );

  useEffect(() => {
    const ac = new AbortController();
    void refresh(ac.signal);
    const tick = setInterval(() => {
      setNow(Date.now());
      if (document.visibilityState === 'visible') void refresh(ac.signal);
    }, POLL_MS);
    const onShow = () => document.visibilityState === 'visible' && void refresh(ac.signal);
    document.addEventListener('visibilitychange', onShow);
    return () => {
      ac.abort();
      clearInterval(tick);
      document.removeEventListener('visibilitychange', onShow);
    };
  }, [refresh]);

  const v = load.view;
  if (load.gone) {
    return (
      <>
        <h1>{t('trip_gone_title')}</h1>
        <p>{t('trip_gone_body')}</p>
        <button type="button" className="btn btn-main" onClick={() => go('/')}>
          {t('watch_new')}
        </button>
      </>
    );
  }
  if (!v) {
    return (
      <div className="skeleton" aria-busy="true">
        <p className="visually-hidden" role="status">
          {t('loading_trip')}
        </p>
        <div className="sk sk-card" />
        <div className="sk sk-line" />
        <div className="sk sk-block" />
      </div>
    );
  }

  const asOf = Date.parse(v.status.dataAsOf ?? v.status.computedAt);
  const ageMin = Math.max(0, Math.round((now - asOf) / 60_000));
  const ago = ageMin < 1 ? t('ago_now') : t('ago', { dur: formatDur(ageMin, lang) });
  const final = FINAL.includes(v.status.state);

  function stopWatching() {
    markDelete(tripId);
    go('/');
    const timer = setTimeout(() => void flushDeletes(), UNDO_MS);
    toast({ text: t('toast_deleted'), ms: UNDO_MS, action: { label: t('undo'), run: () => (clearTimeout(timer), unmarkDelete(tripId)) } });
  }

  return (
    <>
      {v.replay && <p className="banner" data-tone="tight">{t('replay_banner', { set: v.replay.set ?? '' })}</p>}
      {!v.isOwner && <p className="banner">{t('family_banner')}</p>}
      {load.offline && <p className="banner" data-tone="tight">{t('offline_banner')}</p>}

      <StatusCard view={v} />

      <div className="meta">
        <span>{t('updated', { ago, src: v.status.source })}</span>
      </div>
      {v.status.stale && !final && (
        <p className="banner" data-tone="tight">
          {t('stale', { dur: formatDur(ageMin, lang) })}
        </p>
      )}

      {v.owner && !final && <AlertsSwitch tripId={tripId} on={v.owner.alerts.push} onChanged={() => void refresh()} />}
      {v.owner && !final && <EmailAlerts tripId={tripId} on={v.owner.alerts.email} onChanged={() => void refresh()} />}

      {!v.isOwner && (
        <p className="final-eta">
          {t('expected_final', { stn: stn(v.legs[1].toStn, v.names), when: formatWhen(v.legs[1].etaFinal, lang, new Date(now)) })}
        </p>
      )}

      <Timeline view={v} now={now} />

      {v.isOwner && (
        <section className="owner">
          <button type="button" className="btn btn-quiet" onClick={stopWatching}>
            {t('stop_btn')}
          </button>
        </section>
      )}
    </>
  );
}
