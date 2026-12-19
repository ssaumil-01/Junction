import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiErr, FINAL, getTrip } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { cacheView, forgetTrip, myTrips, ownerToken, STORE_EVENT } from '../lib/store';
import { formatDate, istDate } from '../lib/time';
import { STATE_ICON, STATE_TONE, useStatusText } from './StatusCard';

/** Trips made on this phone (from saved owner links). Shows the last status we saw at once, then the server's. */
export function MyTrips() {
  const { t, lang } = useI18n();
  const text = useStatusText();
  const [trips, setTrips] = useState(myTrips);
  useEffect(() => {
    const reread = () => setTrips(myTrips());
    window.addEventListener(STORE_EVENT, reread);
    window.addEventListener('storage', reread);
    void Promise.all(
      myTrips().filter((v) => !FINAL.includes(v.status.state)).map(({ tripId }) =>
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
  if (!trips.length) return null;
  return (
    <section aria-labelledby="my-trips" className="my-trips">
      <h2 id="my-trips">{t('my_trips_title')}</h2>
      <ul>
        {trips.map((v) => (
          <li key={v.tripId}>
            <Link to={`/t/${v.tripId}`} className="trip-link" data-tone={STATE_TONE[v.status.state]}>
              <span className="trip-icon" aria-hidden="true">
                {STATE_ICON[v.status.state]}
              </span>
              <span className="trip-text">
                <strong className="num">
                  {v.legs[0].trainNo} → {v.legs[1].trainNo}
                </strong>
                <span>{text(v).headline}</span>
                {v.replay && <span className="hint">{t('replay_tag')}</span>}
                <span className="hint">
                  {t('my_trips_change', { stn: v.names[v.change.arriveStn] ?? v.change.arriveStn, date: formatDate(istDate(v.legs[1].schedDep), lang) })}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
