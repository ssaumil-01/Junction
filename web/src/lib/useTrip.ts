import { useEffect, useState } from 'react';
import { getTrip, replayMs, type TripView } from './api';
import { cacheView, cachedView, ownerToken } from './store';

/** A trip for the pages under it: the copy on this phone at once, then the server's. `failed` only when there is nothing to show. */
export function useTrip(tripId: string) {
  const [view, setView] = useState<TripView | null>(() => cachedView(tripId));
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const ac = new AbortController();
    getTrip(tripId, ownerToken(tripId), ac.signal).then(
      (v) => (cacheView(v), setView(v)),
      () => !ac.signal.aborted && setFailed(true),
    );
    const tick = setInterval(() => setNow(Date.now()), 60_000);
    return () => {
      ac.abort();
      clearInterval(tick);
    };
  }, [tripId]);
  return { view, failed: failed && !view?.decideBy, now: now - replayMs(view) };
}
