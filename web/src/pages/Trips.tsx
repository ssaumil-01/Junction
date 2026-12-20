import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { ended, TripCard, useMyTrips } from '../components/MyTrips';
import type { TripView } from '../lib/api';
import { useI18n } from '../lib/i18n';

const FILTERS = ['every', 'live', 'ended'] as const;

const words = (v: TripView) =>
  [...v.legs.flatMap((l) => [l.trainNo, l.trainName, l.fromStn, l.toStn]), ...Object.values(v.names)].join(' ').toLowerCase();

/** Every trip made on this phone: search, filter, open, delete. */
export function Trips() {
  const { t } = useI18n();
  const trips = useMyTrips();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('every');
  const shown = trips.filter((v) =>
    (filter === 'every' || ended(v) === (filter === 'ended')) && q.toLowerCase().split(/\s+/).every((w) => words(v).includes(w)));

  return (
    <>
      <h1>{t('my_trips_title')}</h1>
      {trips.length > 0 && (
        <>
          <div className="field">
            <label htmlFor="q">{t('trips_search')}</label>
            <div className="box">
              <Icon name="search" />
              <input id="q" type="search" enterKeyHint="search" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
          </div>
          <fieldset className="chips">
            <legend className="visually-hidden">{t('trips_filter')}</legend>
            <div className="chip-row">
              {FILTERS.map((f) => (
                <label key={f} className="chip">
                  <input type="radio" name="filter" checked={filter === f} onChange={() => setFilter(f)} />
                  <span>{t(`trips_${f}`)}</span>
                </label>
              ))}
            </div>
          </fieldset>
        </>
      )}
      {shown.length > 0 && (
        <ul className="trip-list">
          {shown.map((v) => <TripCard key={v.tripId} view={v} canDelete />)}
        </ul>
      )}
      {!shown.length && <p role="status">{t(trips.length ? 'trips_none' : 'trips_empty')}</p>}
      <p className="hint">{t('trips_note')}</p>
      <Link to="/" className="btn btn-main">
        {t('watch_new')}
      </Link>
    </>
  );
}
