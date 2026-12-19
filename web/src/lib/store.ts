import { ApiErr, deleteTrip, replayMs, type TripView } from './api';

// Everything this phone knows about its trips lives in localStorage (APP_FLOW §1). Storage can be blocked
// (private mode, full disk): then nothing is kept, but the app still works for this visit.
const OWNER = 'cnj:owner:';
const VIEW = 'cnj:view:';
const DEL = 'cnj:del:';
export const STORE_EVENT = 'cnj:store'; // fired when the trip list changes, so lists re-read it
const ping = () => window.dispatchEvent(new Event(STORE_EVENT));
const KEEP_AFTER_MS = 48 * 3600_000; // matches the server: trips are deleted 48 h after the journey

function get(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function set(k: string, v: string) {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* not kept */
  }
}
function del(k: string) {
  try {
    localStorage.removeItem(k);
  } catch {
    /* ignore */
  }
}
function keys(prefix: string): string[] {
  try {
    return Object.keys(localStorage).filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
  } catch {
    return [];
  }
}

export const ownerToken = (id: string) => get(OWNER + id) ?? undefined;
export const saveOwner = (id: string, token: string) => set(OWNER + id, token);

export function cachedView(id: string): TripView | null {
  try {
    return JSON.parse(get(VIEW + id) ?? 'null') as TripView | null;
  } catch {
    return null;
  }
}
export const cacheView = (v: TripView) => set(VIEW + v.tripId, JSON.stringify(v));

export function forgetTrip(id: string) {
  del(OWNER + id);
  del(VIEW + id);
  del(DEL + id);
  ping();
}

/** Trips this phone created, soonest change first. Ended and pending-delete trips are left out. */
export function myTrips(now = Date.now()): TripView[] {
  const pending = new Set(pendingDeletes());
  const out: TripView[] = [];
  for (const id of keys(OWNER)) {
    if (pending.has(id)) continue;
    const v = cachedView(id);
    if (!v) continue;
    if (Date.parse(v.legs[1].etaFinal) + KEEP_AFTER_MS < now - replayMs(v)) {
      [OWNER, VIEW, DEL].forEach((k) => del(k + id)); // no ping: this runs while a list renders
      continue;
    }
    out.push(v);
  }
  return out.sort((a, b) => a.legs[1].schedDep.localeCompare(b.legs[1].schedDep));
}

// Stop watching waits 5 s for Undo before deleting on the server. The mark survives a closed tab,
// so the delete still happens on the next visit.
export const markDelete = (id: string) => (set(DEL + id, '1'), ping());
export const unmarkDelete = (id: string) => (del(DEL + id), ping());
export const pendingDeletes = () => keys(DEL);

/** Sends the deletes still waiting (Undo window over, or the tab closed during it). Failed ones stay for next time. */
export async function flushDeletes() {
  await Promise.all(
    pendingDeletes().map(async (id) => {
      const token = ownerToken(id);
      try {
        if (token) await deleteTrip(id, token);
        forgetTrip(id);
      } catch (e) {
        if (e instanceof ApiErr && (e.status === 404 || e.status === 401)) forgetTrip(id); // gone, or not ours to delete
      }
    }),
  );
}
