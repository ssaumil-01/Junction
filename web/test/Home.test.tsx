// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { App } from '../src/App';
import { I18nProvider, type Lang } from '../src/lib/i18n';
import { formatTime } from '../src/lib/time';
import { apiError, json, T1, T2, view } from './fixtures';

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;
let routes: Record<string, Handler>;
let calls: { url: string; init: RequestInit }[];

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  calls = [];
  routes = {
    'GET /trains/99901': () => json(T1),
    'GET /trains/99902': () => json(T2),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      const key = `${init.method ?? 'GET'} ${new URL(url, 'http://x').pathname}`;
      const h = routes[key];
      if (!h) throw new Error(`no route for ${key}`);
      return h(url, init);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// "Updated just now, 5:20 pm · Source: RailRadar"
const UPDATED = /^Updated just now, \d+:\d\d\s[ap]m · Source: RailRadar$/;

const renderApp = (path = '/', lang: Lang = 'en') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <I18nProvider lang={lang}>
        <App />
      </I18nProvider>
    </MemoryRouter>,
  );

const option = (id: string, arr = 'NDLS', dep = 'NDLS') => ({
  optionId: id, arriveStn: arr, departStn: dep, sameStation: arr === dep, mode: arr === dep ? 'walk' : 'metro', baseTransferMin: arr === dep ? 25 : 35,
  leg1RunDate: '2026-12-18', leg2RunDate: '2026-12-19', schedArrChange: '2026-12-19T00:30:00Z', schedDepChange: '2026-12-19T02:30:00Z', schedSlackMin: 95,
});

async function fillTrains() {
  fireEvent.change(screen.getByLabelText('First train number'), { target: { value: '999 01' } });
  expect(await screen.findByText('99901 · Test One')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Second train number'), { target: { value: '99902' } });
  expect(await screen.findByText('99902 · Test Two')).toBeTruthy();
}

describe('setup', () => {
  it('two numbers are enough: defaults fill the rest, then a trip is created and shown', async () => {
    routes['POST /connections/preview'] = () => json({ options: [option('NDLS>NDLS')], warnings: [] });
    routes['POST /trips'] = () => json({ tripId: 'TRIPaaaaaaaaaaaaaaaaa', ownerToken: 'tok_'.padEnd(32, 'x'), ownerUrl: '', familyUrl: '', trip: view('NOT_STARTED') }, 201);
    renderApp();
    await fillTrains();
    expect((screen.getByLabelText('Where do you get on?') as HTMLInputElement).value).toMatch(/\(LKO\)$/);
    expect((screen.getByLabelText('Where do you get off?') as HTMLInputElement).value).toMatch(/\(BPL\)$/);

    fireEvent.click(screen.getByRole('button', { name: 'Find my connection' }));
    expect(await screen.findByRole('heading', { name: 'A few quick questions' })).toBeTruthy();
    const body = JSON.parse(String(calls.find((c) => c.url.endsWith('/connections/preview'))!.init.body));
    expect(body).toMatchObject({ leg1: { trainNo: '99901', boardStn: 'LKO' }, leg2: { trainNo: '99902', alightStn: 'BPL' } });

    fireEvent.click(screen.getByLabelText('+15 min (luggage, kids)'));
    fireEvent.click(screen.getByRole('button', { name: 'Start watching' }));
    expect(await screen.findByRole('heading', { name: 'Turn on alerts' })).toBeTruthy();
    routes['GET /trips/TRIPaaaaaaaaaaaaaaaaa'] = () => json(view('NOT_STARTED'));
    fireEvent.click(screen.getByRole('link', { name: 'Go to my status' }));
    expect(await screen.findByRole('heading', { name: "Watching. Trains haven't started yet." })).toBeTruthy();

    const create = calls.find((c) => c.url.endsWith('/trips'))!;
    expect(JSON.parse(String(create.init.body))).toMatchObject({ optionId: 'NDLS>NDLS', extraBufferMin: 15, linkedPnr: 'UNSURE', ticketStatus2: 'CONFIRMED', lang: 'en' });
    expect((create.init.headers as Record<string, string>)['idempotency-key']).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(localStorage.getItem('cnj:owner:TRIPaaaaaaaaaaaaaaaaa')).toMatch(/^tok_/);
  });

  it('asks where to change when the trains meet at more than one place', async () => {
    routes['POST /connections/preview'] = () => json({ options: [option('NDLS>NDLS'), option('NZM>NDLS', 'NZM', 'NDLS')], warnings: [] });
    renderApp();
    await fillTrains();
    fireEvent.click(screen.getByRole('button', { name: 'Find my connection' }));
    expect(await screen.findByRole('heading', { name: 'Where do you change trains?' })).toBeTruthy();
    expect(screen.getByText('About 35 min by metro (estimated)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Change at New Delhi \(NDLS\)/ }));
    expect(await screen.findByRole('heading', { name: 'A few quick questions' })).toBeTruthy();
  });

  it('offers the next running date when the train does not run that day', async () => {
    routes['POST /connections/preview'] = () => apiError(422, 'NOT_RUNNING_ON_DATE', 'x', { nextRunDate: '2026-12-21' });
    renderApp();
    await fillTrains();
    fireEvent.click(screen.getByRole('button', { name: 'Find my connection' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Train 99901 doesn't leave Lucknow \(LKO\) on .*It next runs on Mon,\s21\sDec\./);
    fireEvent.click(screen.getByRole('button', { name: /^Use Mon,\s21\sDec$/ }));
    expect((screen.getByLabelText('Date you get on') as HTMLInputElement).value).toBe('2026-12-21');
  });

  it('catches a wrong number, the same train twice, and a short number', async () => {
    routes['GET /trains/12345'] = () => apiError(404, 'TRAIN_NOT_FOUND');
    renderApp();
    fireEvent.change(screen.getByLabelText('First train number'), { target: { value: '12345' } });
    expect(await screen.findByText("We couldn't find train 12345. Check the number on your ticket.")).toBeTruthy();

    fireEvent.change(screen.getByLabelText('First train number'), { target: { value: '99901' } });
    await screen.findByText('99901 · Test One');
    fireEvent.change(screen.getByLabelText('Second train number'), { target: { value: '99901' } });
    expect(screen.getByText('Both trains are the same. Enter your second train.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Find my connection' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Second train number'), { target: { value: '999' } });
    fireEvent.blur(screen.getByLabelText('Second train number'));
    expect(screen.getByText('Train numbers have 5 digits.')).toBeTruthy();
  });

  it('says plainly when train data is down, and retries', async () => {
    let n = 0;
    routes['GET /trains/99901'] = () => (n++ ? json(T1) : apiError(503, 'UPSTREAM_UNAVAILABLE'));
    renderApp();
    fireEvent.change(screen.getByLabelText('First train number'), { target: { value: '99901' } });
    expect(await screen.findByText(/We can't reach train data right now/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('99901 · Test One')).toBeTruthy();
  });
});

describe('PNR paste', () => {
  it('fills both trains, the station, the date and the ticket status, and never keeps the number', async () => {
    const sent: string[] = [];
    routes['POST /pnr/lookup'] = (_u, init) => {
      sent.push(String(init.body));
      return String(init.body).includes('1111111111')
        ? json({ trainNo: '99901', boardStn: 'CNB', toStn: 'NDLS', journeyDate: '2026-12-21' })
        : json({ trainNo: '99902', boardStn: 'NDLS', toStn: 'BPL', journeyDate: '2026-12-22', ticketStatus: 'RAC_WL' });
    };
    renderApp();
    fireEvent.change(screen.getByLabelText('First train PNR'), { target: { value: '111 111 1111' } });
    expect(await screen.findByText('99901 · Test One')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Second train PNR'), { target: { value: '2222222222' } });
    expect(await screen.findByText('99902 · Test Two')).toBeTruthy();
    expect((screen.getByLabelText('Where do you get on?') as HTMLInputElement).value).toMatch(/\(CNB\)$/);
    expect((screen.getByLabelText('Date you get on') as HTMLInputElement).value).toBe('2026-12-21');
    expect(sent).toEqual(['{"pnr":"1111111111"}', '{"pnr":"2222222222"}']);
    const stored = JSON.stringify({ ...sessionStorage, ...localStorage });
    expect(stored).toContain('RAC_WL');
    expect(stored).not.toMatch(/1111111111|2222222222/);
  });

  it('a PNR that is not found says so and leaves the form to type in', async () => {
    routes['POST /pnr/lookup'] = () => apiError(404, 'PNR_NOT_FOUND');
    renderApp();
    fireEvent.change(screen.getByLabelText('First train PNR'), { target: { value: '1111111111' } });
    expect(await screen.findByText(/We couldn't find that PNR/)).toBeTruthy();
    expect(screen.getByLabelText('First train number')).toBeTruthy();
  });
});

describe('trip page', () => {
  const ID = 'TRIPaaaaaaaaaaaaaaaaa';

  it('moves the owner key out of the address and sends it with requests', async () => {
    const fresh = view('ON_TRACK');
    fresh.status = { ...fresh.status, computedAt: new Date().toISOString(), dataAsOf: new Date().toISOString() };
    routes[`GET /trips/${ID}`] = () => json(fresh);
    window.history.replaceState(null, '', `/t/${ID}#k=${'k'.repeat(32)}`);
    renderApp(`/t/${ID}`);
    expect(await screen.findByRole('heading', { name: 'On track' })).toBeTruthy();
    expect(window.location.hash).toBe('');
    expect(localStorage.getItem(`cnj:owner:${ID}`)).toBe('k'.repeat(32));
    expect((calls[0]!.init.headers as Record<string, string>)['x-owner-token']).toBe('k'.repeat(32));
    expect(screen.getByText(UPDATED)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Check 99901 on NTES' }).getAttribute('href')).toBe('https://enquiry.indianrail.gov.in/mntes/');
    expect(screen.getByText('Type 99901 in the search box.')).toBeTruthy();
  });

  it('an old answer triggers a live check, shown as soon as it arrives', async () => {
    const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const v = view('ON_TRACK');
    routes[`GET /trips/${ID}`] = () => json({ ...v, status: { ...v.status, computedAt: at(6), dataAsOf: at(700) } });
    routes[`POST /trips/${ID}/refresh`] = () => json({ ...v, status: { ...v.status, state: 'TIGHT', computedAt: at(0), dataAsOf: at(0) } });
    renderApp(`/t/${ID}`);
    expect(await screen.findByText(UPDATED)).toBeTruthy();
    expect(calls.filter((c) => c.init.method === 'POST')).toHaveLength(1);
  });

  it('a brand new trip says it is checking and asks for a live check at once', async () => {
    const at = new Date().toISOString();
    const v = view('NOT_STARTED');
    let answer = () => apiError(503, 'UPSTREAM_UNAVAILABLE');
    routes[`GET /trips/${ID}`] = () => json({ ...v, status: { ...v.status, unchecked: true, computedAt: at, dataAsOf: at } });
    routes[`POST /trips/${ID}/refresh`] = () => answer();
    renderApp(`/t/${ID}`);
    expect(await screen.findByRole('heading', { name: 'Checking your trains…' })).toBeTruthy();
    await waitFor(() => expect(calls.filter((c) => c.init.method === 'POST')).toHaveLength(1));
    expect(screen.queryByText(/^Updated/)).toBeNull(); // nothing has been asked yet, so no "Updated just now"
    cleanup();

    answer = () => json({ ...v, status: { ...v.status, state: 'ON_TRACK', computedAt: at, dataAsOf: at } });
    renderApp(`/t/${ID}`);
    expect(await screen.findByRole('heading', { name: 'On track' })).toBeTruthy();
    expect(screen.getByText(UPDATED)).toBeTruthy();
  });

  it('reopening a trip never shows the old age while checking, and the home list gets the new status', async () => {
    localStorage.setItem(`cnj:owner:${ID}`, 'k'.repeat(32));
    const v = view('ON_TRACK');
    const old = new Date(Date.now() - 705 * 60_000).toISOString();
    const iso = new Date().toISOString();
    const schedDep = new Date(Date.now() + 3600_000).toISOString();
    const legs: typeof v.legs = [v.legs[0], { ...v.legs[1], schedDep, etaFinal: schedDep }];
    localStorage.setItem(`cnj:view:${ID}`, JSON.stringify({ ...v, legs, status: { ...v.status, stale: true, computedAt: old, dataAsOf: old } }));
    routes[`GET /trips/${ID}`] = () => json({ ...v, legs, status: { ...v.status, state: 'LIKELY_MISS', computedAt: iso, dataAsOf: iso } });
    renderApp(`/t/${ID}`);
    expect(screen.getByText('Checking the trains now…')).toBeTruthy();
    expect(screen.queryByText(/11 hr/)).toBeNull();
    expect(await screen.findByText(UPDATED)).toBeTruthy();
    cleanup();

    localStorage.setItem(`cnj:view:${ID}`, JSON.stringify({ ...v, legs }));
    renderApp();
    expect(screen.getByText('On track')).toBeTruthy();
    expect(await screen.findByText("You'll probably miss train 2")).toBeTruthy();
  });

  it('keeps showing the last answer when the live check fails', async () => {
    const v = view('ON_TRACK');
    const old = new Date(Date.now() - 42 * 60_000).toISOString();
    routes[`GET /trips/${ID}`] = () => json({ ...v, status: { ...v.status, computedAt: old, dataAsOf: old } });
    routes[`POST /trips/${ID}/refresh`] = () => apiError(503, 'UPSTREAM_UNAVAILABLE');
    renderApp(`/t/${ID}`);
    expect(await screen.findByText(/^Updated 42 min ago/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'On track' })).toBeTruthy();
  });

  it('a first visit that gets no answer says so and can try again', async () => {
    let up = false;
    vi.stubGlobal('fetch', vi.fn(async () => (up ? json(view('ON_TRACK', { isOwner: false })) : apiError(500, 'INTERNAL'))));
    renderApp('/t/TRIPaaaaaaaaaaaaaaaaa');
    expect((await screen.findByRole('alert')).textContent).toContain("We can't open this trip right now.");
    up = true;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('On track')).toBeTruthy();
  });

  it('alerts follow the language the owner reads the app in', async () => {
    const owner = { extraBufferMin: 0 as const, linkedPnr: 'UNSURE' as const, ticketStatus2: 'CONFIRMED' as const, alerts: { push: true, email: false } };
    localStorage.setItem('cnj:owner:TRIPaaaaaaaaaaaaaaaaa', 'tok_'.padEnd(32, 'x'));
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => json(view('ON_TRACK', { owner, lang: init?.method === 'PATCH' ? 'hi' : 'en' })));
    vi.stubGlobal('fetch', fetchMock);
    renderApp('/t/TRIPaaaaaaaaaaaaaaaaa', 'hi');
    await waitFor(() => expect(fetchMock.mock.calls.filter(([, i]) => i?.method === 'PATCH').map(([, i]) => i!.body)).toEqual(['{"lang":"hi"}']));
  });

  it('a replay says what day it is from, and counts time by that day', async () => {
    const offsetSec = Math.round((Date.now() - Date.parse('2026-12-18T20:03:00Z')) / 1000);
    vi.stubGlobal('fetch', vi.fn(async () => json(view('ON_TRACK', { replay: { offsetSec }, status: { ...view().status, source: 'Replay' } }))));
    renderApp('/t/TRIPaaaaaaaaaaaaaaaaa');
    expect(await screen.findByText(/^Replay of recorded data from Sat,\s19\sDec\. Not live\.$/)).toBeTruthy();
    expect(await screen.findByText(/Updated 3 min ago/)).toBeTruthy();
  });

  it('family view: read-only banner, final arrival, no controls', async () => {
    routes[`GET /trips/${ID}`] = () => json(view('TIGHT', { isOwner: false }));
    renderApp(`/t/${ID}`);
    expect(await screen.findByText('Shared trip · read-only')).toBeTruthy();
    expect(screen.getByText(/Expected at Bhopal \(BPL\): 3:00 pm/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop watching' })).toBeNull();
  });

  it('flags old data', async () => {
    const v = view('ON_TRACK');
    routes[`GET /trips/${ID}`] = () => json({ ...v, status: { ...v.status, stale: true, dataAsOf: new Date(Date.now() - 42 * 60_000).toISOString() } });
    renderApp(`/t/${ID}`);
    expect(await screen.findByText("Data is 42 min old. We'll keep trying.")).toBeTruthy();
  });

  it('shows the ended page for a deleted trip and forgets it', async () => {
    localStorage.setItem(`cnj:owner:${ID}`, 'k'.repeat(32));
    routes[`GET /trips/${ID}`] = () => apiError(404, 'TRIP_NOT_FOUND');
    renderApp(`/t/${ID}`);
    expect(await screen.findByRole('heading', { name: 'This trip has ended or was deleted.' })).toBeTruthy();
    expect(localStorage.getItem(`cnj:owner:${ID}`)).toBeNull();
  });

  it('Stop watching goes home with Undo; Undo keeps the trip and sends no delete', async () => {
    localStorage.setItem(`cnj:owner:${ID}`, 'k'.repeat(32));
    routes[`GET /trips/${ID}`] = () => json(view('ON_TRACK'));
    renderApp(`/t/${ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Stop watching' }));
    expect(await screen.findByText('Trip deleted.')).toBeTruthy();
    expect(screen.queryByText('Your trips on this phone')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('Your trips on this phone')).toBeTruthy();
    expect(calls.some((c) => c.init.method === 'DELETE')).toBe(false);
  });

  it('a delete left pending (tab closed during Undo) is sent on the next visit', async () => {
    localStorage.setItem(`cnj:owner:${ID}`, 'k'.repeat(32));
    localStorage.setItem(`cnj:del:${ID}`, '1');
    routes[`DELETE /trips/${ID}`] = () => new Response(null, { status: 204 });
    renderApp('/');
    await waitFor(() => expect(localStorage.getItem(`cnj:owner:${ID}`)).toBeNull());
    expect(calls.find((c) => c.init.method === 'DELETE')).toBeTruthy();
  });
});

describe('home', () => {
  it('lists trips saved on this phone with their last status', () => {
    localStorage.setItem('cnj:owner:TRIPaaaaaaaaaaaaaaaaa', 'k'.repeat(32));
    localStorage.setItem('cnj:view:TRIPaaaaaaaaaaaaaaaaa', JSON.stringify({ ...view('AT_RISK'), legs: view().legs.map((l, i) => (i ? { ...l, etaFinal: new Date(Date.now() + 3600e3).toISOString() } : l)) }));
    renderApp('/');
    const link = screen.getByRole('link', { name: /99901 → 99902/ });
    expect(link.getAttribute('href')).toBe('/t/TRIPaaaaaaaaaaaaaaaaa');
    expect(link.textContent).toContain('At risk');
  });

  it('all trips: search, filter, and delete with Undo', async () => {
    const save = (id: string, v: ReturnType<typeof view>) => {
      localStorage.setItem(`cnj:owner:${id}`, 'k'.repeat(32));
      localStorage.setItem(`cnj:view:${id}`, JSON.stringify({ ...v, tripId: id }));
    };
    const soon = view('ON_TRACK').legs.map((l) => ({ ...l, trainNo: l.trainNo.replace('999', '888') })) as ReturnType<typeof view>['legs'];
    soon[1].etaFinal = new Date().toISOString();
    const legs = view().legs;
    legs[1].etaFinal = new Date().toISOString();
    save('LIVEaaaaaaaaaaaaaaaaa', view('ON_TRACK', { legs: soon }));
    save('DONEaaaaaaaaaaaaaaaaa', view('DONE', { legs }));
    routes['GET /trips/LIVEaaaaaaaaaaaaaaaaa'] = () => json(view('ON_TRACK', { tripId: 'LIVEaaaaaaaaaaaaaaaaa', legs: soon }));
    renderApp('/trips');
    const links = () => screen.queryAllByRole('link', { name: / → / }).map((l) => l.querySelector('strong')!.textContent);
    expect(links()).toEqual(['88801 → 88802', '99901 → 99902']);
    fireEvent.click(screen.getByRole('radio', { name: 'Ended' }));
    expect(links()).toEqual(['99901 → 99902']);
    fireEvent.click(screen.getByRole('radio', { name: 'All' }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'lucknow 888' } });
    expect(links()).toEqual(['88801 → 88802']);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'mumbai' } });
    expect(screen.getByText('No trips match. Try another train or station.')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete trip 99901 → 99902' }));
    expect(links()).toEqual(['88801 → 88802']);
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(links()).toEqual(['88801 → 88802', '99901 → 99902']);
  });

  it('the theme button switches the colours and remembers the choice', () => {
    renderApp();
    fireEvent.click(screen.getByRole('button', { name: 'Switch to dark colours' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('cnj.theme')).toBe('dark');
    fireEvent.click(screen.getByRole('button', { name: 'Switch to light colours' }));
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('switches to Hindi and sets the page language', () => {
    renderApp('/');
    fireEvent.click(screen.getByRole('button', { name: 'हिं, हिन्दी' }));
    expect(document.documentElement.lang).toBe('hi');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/ट्रेन/);
    expect(screen.getByLabelText('पहली ट्रेन का नंबर')).toBeTruthy();
  });

  it('unknown paths show the not-found page with a way home', () => {
    renderApp('/nowhere');
    expect(screen.getByRole('link', { name: 'Go to the start' })).toBeTruthy();
  });
});

describe('formatTime', () => {
  it('formats IST in 12-hour time across midnight', () => {
    expect(formatTime('2026-12-18T19:45:00Z', 'en')).toBe('1:15\u00a0am');
    expect(formatTime('2026-12-18T02:10:00Z', 'hi')).toMatch(/7:40/);
  });
});

describe('i18n files', async () => {
  const en = (await import('../src/i18n/en.json')).default;
  const hi = (await import('../src/i18n/hi.json')).default;
  it('Hindi has every English key', () => {
    expect(Object.keys(hi).sort()).toEqual(Object.keys(en).sort());
  });
});
