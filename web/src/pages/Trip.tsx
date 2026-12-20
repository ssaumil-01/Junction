import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertsSwitch } from '../components/AlertsSwitch';
import { BatteryTip } from '../components/BatteryTip';
import { DecideCard } from '../components/Decide';
import { EditTrip } from '../components/EditTrip';
import { EmailAlerts } from '../components/EmailAlerts';
import { Icon } from '../components/Icon';
import { PlanBPreview } from '../components/PlanB';
import { ShareTrip } from '../components/ShareTrip';
import { StatusCard } from '../components/StatusCard';
import { Timeline } from '../components/Timeline';
import { ApiErr, FINAL, getTrip, patchTrip, refreshTrip, replayMs, type State, type TripView } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { cacheView, cachedView, forgetTrip, ownerToken, saveOwner } from '../lib/store';
import { formatDate, formatDur, formatTime, formatWhen } from '../lib/time';
import { stn, useDeleteTrip, useGo } from '../lib/ui';

const POLL_MS = 60_000;
const FRESH_MS = 5 * 60_000; // the server checks the trains again at most this often
const IN_DANGER: State[] = ['AT_RISK', 'LIKELY_MISS', 'MISSED', 'CANCELLED', 'DIVERTED'];
// In these states the traveller is probably not on train 2, so its arrival time would mislead the family.
const NO_ARRIVAL: State[] = ['LIKELY_MISS', 'MISSED', 'CANCELLED', 'DIVERTED'];

/** Moves the owner token from "#k=..." into storage and out of the address bar (APP_FLOW §1). */
function takeTokenFromHash(id: string) {
  const k = /^#k=([A-Za-z0-9_-]{16,128})$/.exec(window.location.hash)?.[1];
  if (!k) return;
  saveOwner(id, k);
  history.replaceState(history.state, '', window.location.pathname + window.location.search);
}

type Load = { view: TripView | null; gone: boolean; offline: boolean; failed?: boolean };

/** S5 status (owner) and S8 family view. Shows the saved copy at once, then refreshes every minute. */
export function Trip() {
  const { tripId = '' } = useParams();
  const { t, lang } = useI18n();
  const go = useGo();
  const remove = useDeleteTrip();
  const [load, setLoad] = useState<Load>(() => {
    takeTokenFromHash(tripId);
    return { view: cachedView(tripId), gone: false, offline: false };
  });
  const [clock, setClock] = useState(Date.now);
  const now = clock - replayMs(load.view);
  const [checking, setChecking] = useState(true); // true on open: never show a saved age before we have asked

  const show = useCallback((v: TripView) => {
    cacheView(v);
    setLoad({ view: v, gone: false, offline: false });
    setClock(Date.now());
  }, []);
  const refresh = useCallback(
    (signal?: AbortSignal) =>
      getTrip(tripId, ownerToken(tripId), signal)
        .then(async (view) => {
          show(view); // the saved answer at once, then a live check if that answer is old
          if (FINAL.includes(view.status.state) || (!view.status.unchecked && Date.now() - replayMs(view) - Date.parse(view.status.computedAt) < FRESH_MS)) return;
          setChecking(true);
          try {
            show(await refreshTrip(tripId, ownerToken(tripId), signal));
          } catch {
            // Upstream is down or busy: what is shown stays, with its age. The next minute tries again.
          }
        })
        .catch((e: unknown) => {
          if (signal?.aborted) return;
          if (e instanceof ApiErr && e.status === 404) {
            forgetTrip(tripId);
            setLoad({ view: null, gone: true, offline: false });
          } else setLoad((l) => ({ ...l, failed: true, offline: e instanceof ApiErr && e.code === 'OFFLINE' }));
        })
        .finally(() => !signal?.aborted && setChecking(false)),
    [tripId, show],
  );

  useEffect(() => {
    const ac = new AbortController();
    void refresh(ac.signal);
    const tick = setInterval(() => {
      setClock(Date.now());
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
  // Alerts follow the language the owner reads the app in.
  useEffect(() => {
    const token = ownerToken(tripId);
    if (token && v?.owner && v.lang && v.lang !== lang) patchTrip(tripId, token, { lang }).then(show, () => {}); // next visit tries again
  }, [tripId, lang, v?.owner, v?.lang, show]);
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
  if (!v && load.failed) {
    return (
      <div className="alert" role="alert">
        <p>{t(load.offline ? 'err_offline' : 'err_open')}</p>
        <button type="button" className="btn" onClick={() => (setLoad({ view: null, gone: false, offline: false }), void refresh())}>
          {t('retry')}
        </button>
      </div>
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
  const { state, reason } = v.status;
  const final = FINAL.includes(state);
  // Nothing to decide about a cancelled train 2: its refund is automatic.
  const decide = v.decideBy?.show && v.decideBy.ruleId !== 'CANCELLED_AUTO';
  // With train 1 cancelled the traveller may never reach the change, so later trains from there don't help.
  const planB = IN_DANGER.includes(state) && reason !== 'CANCELLED_1';

  const updated = checking || v.status.unchecked ? t('checking_now') : t('updated', { ago, time: formatTime(new Date(asOf).toISOString(), lang), src: v.status.source });

  return (
    <>
      {v.replay && <p className="banner" data-tone="tight">{t('replay_banner', { date: formatDate(v.legs[1].runDate, lang) })}</p>}
      {!v.isOwner && <p className="banner">{t('family_banner')}</p>}
      {load.offline && <p className="banner" data-tone="tight">{t('offline_banner')}</p>}

      <div className="cols">
        <div className="col">
          <StatusCard view={v} />
          <div className="meta">
            <Icon name="clock" />
            <span role="status">{updated}</span>
          </div>
          {v.status.stale && !final && !checking && (
            <p className="banner" data-tone="tight">
              {t('stale', { dur: formatDur(ageMin, lang) })}
            </p>
          )}

          {decide && <DecideCard view={v} now={now} />}
          {planB && <PlanBPreview key={state} view={v} now={now} />}
          {v.owner && !final && (
            <section className="panel">
              <AlertsSwitch tripId={tripId} on={v.owner.alerts.push} onChanged={() => void refresh()} />
              <EmailAlerts tripId={tripId} on={v.owner.alerts.email} onChanged={() => void refresh()} />
            </section>
          )}
          {v.owner?.alerts.push && !final && <BatteryTip />}
          {!v.isOwner && !NO_ARRIVAL.includes(state) && (
            <p className="final-eta">
              {t('expected_final', { stn: stn(v.legs[1].toStn, v.names), when: formatWhen(v.legs[1].etaFinal, lang, new Date(now)) })}
            </p>
          )}
        </div>

        <div className="col">
          <Timeline view={v} now={now} />
          {v.decideBy && !decide && (v.isOwner ? state !== 'DONE' : IN_DANGER.includes(state)) && (
            <Link to={`/t/${tripId}/decide`} className="btn btn-quiet">
              <Icon name="ticket" />
              {t(IN_DANGER.includes(state) ? 'decide_see' : 'decide_link')}
            </Link>
          )}
          {v.isOwner && (
            <section className="owner">
              {v.owner && !final && <EditTrip tripId={tripId} owner={v.owner} onChanged={show} />}
              {!final && <ShareTrip tripId={tripId} />}
              <button type="button" className="btn btn-quiet" onClick={() => (remove(tripId), go('/'))}>
                <Icon name="stop" />
                {t('stop_btn')}
              </button>
            </section>
          )}
        </div>
      </div>
    </>
  );
}
