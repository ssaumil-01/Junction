import type { Stop } from './api';

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Fewest single-letter fixes that turn `q` into the start of `word`. */
function typos(q: string, word: string): number {
  let row = Array.from({ length: word.length + 1 }, (_, i) => i);
  for (let i = 1; i <= q.length; i++) {
    const next = [i];
    for (let j = 1; j <= word.length; j++) next[j] = Math.min(next[j - 1]! + 1, row[j]! + 1, row[j - 1]! + (q[i - 1] === word[j - 1] ? 0 : 1));
    row = next;
  }
  return Math.min(...row);
}

/** Stops matching what the user typed, in route order. Close spellings count only when nothing matches exactly. */
export function findStations(stops: Stop[], typed: string): { stops: Stop[]; exact: boolean } {
  const q = plain(typed);
  if (!q) return { stops, exact: false };
  const hits = stops.filter((s) => plain(s.code).startsWith(q) || plain(s.name).includes(q));
  if (hits.length || q.length < 4) return { stops: hits, exact: true };
  const allowed = Math.floor(q.length / 3);
  return { stops: stops.filter((s) => [s.name, ...s.name.split(/\s+/)].some((w) => typos(q, plain(w)) <= allowed)), exact: false };
}
