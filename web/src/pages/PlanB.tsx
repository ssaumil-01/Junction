import { Navigate, useParams } from 'react-router-dom';
import { PlanBCard, usePlanB } from '../components/PlanB';
import { ApiErr } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { stn, useErrorText } from '../lib/ui';
import { useTrip } from '../lib/useTrip';

/** S6: later direct trains to the same destination. */
export function PlanB() {
  const { tripId = '' } = useParams();
  const { t } = useI18n();
  const errorText = useErrorText();
  const { view, failed, now } = useTrip(tripId);
  const { trains, retry } = usePlanB(tripId);
  if (failed && !view) return <Navigate to={`/t/${tripId}`} replace />;
  if (!view) return <div className="sk sk-block" aria-busy="true" />;

  const finalStn = stn(view.legs[1].toStn, view.names);
  return (
    <>
      <h1>{t('planb_title', { city: view.names[view.change.arriveStn] ?? view.change.arriveStn, stn: finalStn })}</h1>
      {!trains && (
        <div className="skeleton" aria-busy="true">
          <p role="status">{t('planb_loading')}</p>
          <div className="sk sk-card" />
          <div className="sk sk-card" />
        </div>
      )}
      {trains instanceof ApiErr && (
        <>
          <p className="alert" role="alert">
            {errorText(trains.code, trains.message)}
          </p>
          <button type="button" className="btn btn-main" onClick={retry}>
            {t('retry')}
          </button>
        </>
      )}
      {Array.isArray(trains) && (
        <>
          {trains.length ? <p>{t('planb_help')}</p> : <p>{t('planb_none')}</p>}
          {trains.map((p) => (
            <PlanBCard key={`${p.trainNo}${p.dep}`} train={p} finalStn={finalStn} now={now} heading="h2" />
          ))}
        </>
      )}
    </>
  );
}
