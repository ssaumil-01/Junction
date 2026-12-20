import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiErr, FINAL, getTrip, type TripView } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { cacheView, forgetTrip, myTrips, ownerToken, STORE_EVENT } from '../lib/store';
import { formatDate, istDate } from '../lib/time';
import { useDeleteTrip } from '../lib/ui';
import { Icon } from './Icon';
import { STATE_ICON, STATE_TONE, useStatusText } from './StatusCard';

export const ended = (v: TripView) => FINAL.includes(v.status.state);

/** Trips made on this phone (from saved owner links), the ones still running first. The last status we saw at once, then the server's. */
export function useMyTrips() {
  const [trips, setTrips] = useState(myTrips);
  useEffect(() => {
    const reread = () => setTrips(myTrips());
    window.addEventListener(STORE_EVENT, reread);
    window.addEventListener('storage', reread);
    void Promise.all(
      myTrips().filter((v) => !ended(v)).map(({ tripId }) =>
        getTrip(tripId, ownerToken(tripId)).then(cacheView, (e) => {
          if (e instanceof ApiErr && e.status === 404) forgetTrip(tripId);
        }),
      ),
    ).then(reread);
    return () => {
      window.removeEventListener(STORE_EVENT, reread);
      window.removeEventListener('storage', reread);
    };
  }, []);
  return [...trips.filter((v) => !ended(v)), ...trips.filter(ended)];
}

export function TripCard({ view: v, canDelete }: { view: TripView; canDelete?: boolean }) {
  const { t, lang } = useI18n();
  const text = useStatusText();
  const remove = useDeleteTrip();
  const tone = STATE_TONE[v.status.state];
  const trains = `${v.legs[0].trainNo} → ${v.legs[1].trainNo}`;
  return (
    <li className="trip-card">
      <Link to={`/t/${v.tripId}`} className="trip-link">
        <span className="tile" data-tone={tone}>
          <Icon name={STATE_ICON[v.status.state]} />
        </span>
        <span className="trip-text">
          <strong className="num">{trains}</strong>
          <span className="badge" data-tone={tone}>{text(v).headline}</span>
          {v.replay && <span className="hint">{t('replay_tag')}</span>}
          <span className="hint">
            {t('my_trips_change', { stn: v.names[v.change.arriveStn] ?? v.change.arriveStn, date: formatDate(istDate(v.legs[1].schedDep), lang) })}
          </span>
        </span>
        {!canDelete && <Icon name="next" />}
      </Link>
      {canDelete && (
        <button type="button" className="trip-del" aria-label={t('trips_delete', { trains })} onClick={() => remove(v.tripId)}>
          <Icon name="trash" />
        </button>
      )}
    </li>
  );
}

/** Home: the first two trips, and a way to all of them. */
export function MyTrips() {
  const { t } = useI18n();
  const trips = useMyTrips();
  if (!trips.length) return null;
  return (
    <section aria-labelledby="my-trips" className="my-trips">
      <h2 id="my-trips">{t('my_trips_title')}</h2>
      <ul className="trip-list">
        {trips.slice(0, 2).map((v) => <TripCard key={v.tripId} view={v} />)}
      </ul>
      <Link to="/trips" className="link">
        {t('trips_all', { n: trips.length })}
      </Link>
    </section>
  );
}
