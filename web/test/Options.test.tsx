// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { App } from '../src/App';
import { I18nProvider, type Lang } from '../src/lib/i18n';
import type { DecideBy, PlanB } from '../src/lib/api';
import { json, view } from './fixtures';

const ID = 'TRIPaaaaaaaaaaaaaaaaa';
const NOW = new Date('2026-12-18T14:00:00Z'); // 7:30 pm IST, 12.5 h before train 2
const line = (ruleId: string, text: string, textHi?: string) => ({ ruleId, text, ...(textHi ? { textHi } : {}), sourceUrl: 'https://example.org/rules', checkedOn: '2026-12-19', status: 'OK' });
const decide = (over: Partial<DecideBy> = {}): DecideBy => ({
  show: true, deadline: '2026-12-18T18:30:00Z', deductionPct: 50, ruleId: 'CANCEL_24_8H', disclaimer: 'x',
  lines: [line('CANCEL_24_8H', 'Cancel before 12:00 am: 50%'), line('TDR', 'Refund is automatic.', 'रिफ़ंड अपने आप आता है।')], ...over,
});
const train = (trainNo: string, over = {}) => ({
  trainNo, trainName: 'Test Three', fromStn: 'NDLS', fromName: 'New Delhi', dep: '2026-12-19T05:00:00Z', arrFinal: '2026-12-19T12:00:00Z',
  delayMin: null, move: null, irctcUrl: 'https://www.irctc.co.in/nget/train-search', ...over,
});

let trip = view('LIKELY_MISS', { decideBy: decide() });
let plan: PlanB = { alternatives: [train('99903'), train('99904', { fromStn: 'NZM', fromName: 'Hazrat Nizamuddin', delayMin: 20, move: { mode: 'metro', min: 35 } })], catchUp: [] };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  localStorage.clear();
  localStorage.setItem(`cnj:owner:${ID}`, 'tok_'.padEnd(32, 'x'));
  trip = view('LIKELY_MISS', { decideBy: decide() });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => json(url.endsWith('/plan-b') ? plan : trip)));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const open = (path = '', lang: Lang = 'en') =>
  render(
    <MemoryRouter initialEntries={[`/t/${ID}${path}`]}>
      <I18nProvider lang={lang}>
        <App />
      </I18nProvider>
    </MemoryRouter>,
  );

describe('status page: options when the change is in danger', () => {
  it('shows the refund deadline and the next train, with links to both pages', async () => {
    open();
    expect(await screen.findByText(/^Decide by 12:00\sam/)).toBeTruthy();
    expect(screen.getByText(/50% of the fare is deducted. After that, no refund./)).toBeTruthy();
    expect(await screen.findByText('99903 Test Three')).toBeTruthy();
    expect(screen.queryByText('99904 Test Three')).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'See all later trains' }));
    expect(await screen.findByRole('heading', { name: 'Later trains from New Delhi to Bhopal (BPL)' })).toBeTruthy();
  });

  it('is one quiet link while the change looks fine', async () => {
    trip = view('ON_TRACK', { decideBy: decide({ show: false }) });
    open();
    fireEvent.click(await screen.findByRole('link', { name: 'What if I miss it?' }));
    expect(await screen.findByRole('heading', { name: 'What if I miss train 2?' })).toBeTruthy();
  });

  it('does not say "decide by" for a cancelled train 2', async () => {
    const v = view('CANCELLED', { decideBy: decide({ deadline: null, deductionPct: null, ruleId: 'CANCELLED_AUTO', lines: [line('CANCELLED_AUTO', 'Automatic refund.')] }) });
    trip = { ...v, status: { ...v.status, reason: 'CANCELLED_2' } };
    open();
    expect(await screen.findByText('Train 99902 is cancelled')).toBeTruthy();
    expect(screen.queryByText(/Decide by/)).toBeNull();
    expect(screen.getByText('Cancelled')).toBeTruthy();
    expect(screen.queryByText(/^Leaves New Delhi \(NDLS\) 8:00/)).toBeNull(); // no departure time for a cancelled train
  });
});

describe('changing the answers', () => {
  const owner = { extraBufferMin: 0 as const, linkedPnr: 'UNSURE' as const, ticketStatus2: 'CONFIRMED' as const, alerts: { push: true, email: false } };
  it('saves a tap at once and shows the new status', async () => {
    trip = view('ON_TRACK', { owner });
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => json(init?.method === 'PATCH' ? view('TIGHT', { owner: { ...owner, extraBufferMin: 30 } }) : trip));
    vi.stubGlobal('fetch', fetchMock);
    open();
    fireEvent.click(await screen.findByText('Change your answers'));
    fireEvent.click(screen.getByLabelText('+30 min (elderly, wheelchair)'));
    expect(await screen.findByText('Saved. The status above is up to date.')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Tight but likely OK');
    const patch = fetchMock.mock.calls.find(([, i]) => i?.method === 'PATCH')!;
    expect(patch[1]!.body).toBe('{"extraBufferMin":30}');
  });
  it('is not there for family', async () => {
    trip = view('ON_TRACK', { isOwner: false });
    localStorage.clear();
    open();
    expect(await screen.findByText(/read-only/)).toBeTruthy();
    expect(screen.queryByText('Change your answers')).toBeNull();
  });
});

describe('Plan B page', () => {
  it('lists later trains, how to reach another station, and says when live timing is unknown', async () => {
    open('/plan-b');
    expect(await screen.findByText('99903 Test Three')).toBeTruthy();
    expect(screen.getByText('99904 Test Three')).toBeTruthy();
    expect(screen.getByText('Go by metro to Hazrat Nizamuddin, about 35 min')).toBeTruthy();
    expect(screen.getByText('Running 20 min late')).toBeTruthy();
    expect(screen.getAllByText('Scheduled time')).toHaveLength(1);
    expect(screen.getAllByRole('link', { name: /Check seats on IRCTC/ })).toHaveLength(2);
  });

  it('says so when there is nothing later, and offers a retry when the list cannot load', async () => {
    const full = plan;
    plan = { alternatives: [], catchUp: [] };
    open('/plan-b');
    expect(await screen.findByText(/No other direct trains/)).toBeTruthy();
    cleanup();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith('/plan-b') ? json({ error: { code: 'UPSTREAM_UNAVAILABLE' } }, 503) : json(trip))));
    open('/plan-b');
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
    plan = full;
  });
});

describe('Decide page', () => {
  it('gives the deadline, every rule with its source and date, and the disclaimer', async () => {
    open('/decide');
    expect(await screen.findByText(/^Decide by 12:00\sam/)).toBeTruthy();
    expect(screen.getByText('Refund is automatic.')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: /Source/ })).toHaveLength(2);
    expect(screen.getAllByText(/Checked/)).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Open IRCTC' })).toBeTruthy();
    expect(screen.getByText(/guidance, not official advice/)).toBeTruthy();
  });

  it('speaks Hindi, rules included', async () => {
    open('/decide', 'hi');
    expect(await screen.findByText('रिफ़ंड अपने आप आता है।')).toBeTruthy();
    expect(screen.queryByText('Refund is automatic.')).toBeNull();
  });

  it('never claims a refund once the last deadline has passed', async () => {
    trip = view('LIKELY_MISS', { decideBy: decide({ deadline: null, deductionPct: 100, ruleId: 'CANCEL_LT_8H', lines: [line('CANCEL_LT_8H', 'x')] }) });
    open('/decide');
    expect(await screen.findByText('The time to cancel for a refund has probably passed. Check IRCTC.')).toBeTruthy();
  });

  it('says a deadline has passed when the page stays open over it', async () => {
    vi.setSystemTime('2026-12-18T18:31:00Z');
    open('/decide');
    expect(await screen.findByText(/This deadline has just passed/)).toBeTruthy();
  });
});

describe('sharing', () => {
  it('sends the read-only link, never the owner key', async () => {
    const share = vi.fn(async (_: ShareData) => {});
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { share }));
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Share with family' }));
    await waitFor(() => expect(share).toHaveBeenCalled());
    expect(share.mock.calls[0]![0]).toEqual({ text: 'Track my train connection:', url: `${location.origin}/t/${ID}` });
    expect(JSON.stringify(share.mock.calls)).not.toContain('tok_');
  });

  it('copies the link where the phone has no share sheet', async () => {
    const writeText = vi.fn(async (_: string) => {});
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { share: undefined, clipboard: { writeText } }));
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Share with family' }));
    expect(await screen.findByText('Link copied.')).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/t/${ID}`);
  });

  it('family sees the arrival time, no controls, and no arrival claim once train 2 is missed', async () => {
    localStorage.clear();
    trip = view('ON_TRACK', { isOwner: false, decideBy: decide({ show: false }) });
    open();
    expect(await screen.findByText(/Expected at Bhopal \(BPL\)/)).toBeTruthy();
    for (const name of ['Share with family', 'Stop watching', 'Turn on alerts', 'Email me too']) expect(screen.queryByRole('button', { name })).toBeNull();
    cleanup();
    trip = view('MISSED', { isOwner: false, decideBy: decide({ show: false, deadline: null }) });
    open();
    expect(await screen.findByText('Train 2 has left')).toBeTruthy();
    expect(screen.queryByText(/Expected at/)).toBeNull();
  });
});

describe('battery tip', () => {
  it('shows once on Android while alerts are on', async () => {
    trip = view('ON_TRACK', { decideBy: decide({ show: false }), owner: { extraBufferMin: 0, linkedPnr: 'NO', ticketStatus2: 'CONFIRMED', alerts: { push: true, email: false } } });
    vi.stubGlobal('navigator', Object.create(navigator, { userAgent: { value: 'Mozilla/5.0 (Linux; Android 10; K) Chrome/143 Mobile' } }));
    open();
    expect(await screen.findByText(/delay alerts to save battery/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'OK, got it' }));
    expect(screen.queryByText(/delay alerts/)).toBeNull();
    cleanup();
    open();
    expect(await screen.findByText('Alerts are on for this trip.')).toBeTruthy();
    expect(screen.queryByText(/delay alerts/)).toBeNull();
  });
});
