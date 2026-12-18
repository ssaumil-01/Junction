// Task 0.2 data test: calls each RailRadar endpoint once and saves raw responses
// to fixtures/recordings/<date>/ (git-ignored, never committed).
// Usage (PowerShell):  $env:RR_KEY = <from SSM>; node scripts/spike.mjs [train1 train2 train3]
// About 10 requests. Never prints the key. PNR is tested only if RR_PNR is set, and only its shape is saved.
import { mkdirSync, writeFileSync } from 'node:fs';

const KEY = process.env.RR_KEY;
if (!KEY) {
  console.error('Set $env:RR_KEY first (see the manual step).');
  process.exit(1);
}
const BASE = process.env.RR_BASE ?? 'https://api.railradar.in';
const trains = process.argv.slice(2).length ? process.argv.slice(2) : ['12951', '12301', '12627'];
const ist = new Date(Date.now() + 5.5 * 3600e3);
const today = ist.toISOString().slice(0, 10);
const tomorrow = new Date(ist.getTime() + 864e5).toISOString().slice(0, 10);
const dir = `fixtures/recordings/${today}`;
mkdirSync(dir, { recursive: true });

// Replace every leaf value with its type, so no personal data is kept.
const shape = (v) =>
  Array.isArray(v) ? (v.length ? [shape(v[0])] : []) : v && typeof v === 'object'
    ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x)]))
    : v === null ? null : typeof v;

async function call(name, path, { shapeOnly = false } = {}) {
  const t0 = Date.now();
  let status = 0, body = null, err = null, headers = {};
  try {
    const res = await fetch(BASE + path, { headers: { Authorization: `Bearer ${KEY}` } });
    status = res.status;
    for (const h of ['x-ratelimit-limit-month', 'x-ratelimit-remaining-month', 'x-ratelimit-limit-min', 'x-ratelimit-remaining-min', 'cache-control', 'age'])
      if (res.headers.get(h) !== null) headers[h] = res.headers.get(h);
    const text = await res.text();
    try { body = JSON.parse(text); } catch { body = text.slice(0, 500); }
  } catch (e) {
    err = String(e?.message ?? e);
  }
  const ms = Date.now() - t0;
  const saved = shapeOnly ? shape(body) : body;
  const safePath = shapeOnly ? path.replace(/\d{10}/, '<pnr>') : path;
  writeFileSync(`${dir}/${name}.json`, JSON.stringify({ path: safePath, status, ms, headers, fetchedAt: new Date().toISOString(), body: saved, err }, null, 2));
  const d = body?.data;
  const note = name.startsWith('live-') && d
    ? `delay=${d.delayMinutes} updated=${d.lastUpdatedAt} status=${d.status} stops=${d.route?.length} exceptions=${JSON.stringify(d.exceptions ?? []).slice(0, 80)}`
    : d?.count !== undefined ? `count=${d.count}` : body?.error ? `error=${body.error.code ?? JSON.stringify(body.error).slice(0, 80)}` : '';
  console.log(`${String(status).padEnd(4)}${String(ms).padStart(5)}ms  ${name.padEnd(22)} ${note}`);
  return headers;
}

console.log(`RailRadar data test, ${new Date().toISOString()} (IST date ${today})\n`);
for (const t of trains) await call(`schedule-${t}`, `/v1/trains/${t}`);
for (const t of trains) await call(`live-${t}`, `/v1/trains/${t}/live`);
for (const s of ['NDLS', 'NZM']) await call(`board-${s}`, `/v1/stations/${s}/live?hours=4`);
await call('between-NDLS-LKO', `/v1/trains/between/NDLS/LKO?date=${tomorrow}`);
await call('between-NZM-LKO', `/v1/trains/between/NZM/LKO?date=${tomorrow}`);
const last = await call('search-rajdhani', `/v1/lookup/search/trains?q=rajdhani&limit=5`);
if (process.env.RR_PNR) await call('pnr', `/v1/pnr/${process.env.RR_PNR}`, { shapeOnly: true });

console.log(`\nQuota after run: ${last['x-ratelimit-remaining-month'] ?? '?'} of ${last['x-ratelimit-limit-month'] ?? '?'} this month, ${last['x-ratelimit-remaining-min'] ?? '?'}/min left.`);
console.log(`Saved to ${dir}/ (local only).`);
