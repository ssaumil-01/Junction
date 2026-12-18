// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { App } from '../src/App';
import { I18nProvider } from '../src/lib/i18n';
import { json, view } from './fixtures';

const ID = 'TRIPaaaaaaaaaaaaaaaaa';
const TOKEN = 'tok_'.padEnd(32, 'x');
let calls: { key: string; init: RequestInit }[];
let permission: NotificationPermission;
let alertsOn: boolean;
let emailOn: boolean;
let emailRefused: boolean;
const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'p', auth: 'a' } }) };
const subscribe = vi.fn(async () => sub);
const ownerView = (push: boolean) => view('NOT_STARTED', { owner: { extraBufferMin: 0, linkedPnr: 'UNSURE', ticketStatus2: 'CONFIRMED', alerts: { push, email: emailOn } } });

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(`cnj:owner:${ID}`, TOKEN);
  calls = [];
  permission = 'granted';
  alertsOn = false;
  emailOn = false;
  emailRefused = false;
  sessionStorage.clear();
  subscribe.mockClear();
  const routes: Record<string, () => Response> = {
    'GET /config/public': () => json({ vapidPublicKey: 'BAAA', provider: 'railradar', replay: false }),
    [`POST /trips/${ID}/push`]: () => ((alertsOn = true), new Response(null, { status: 201 })),
    [`DELETE /trips/${ID}/push`]: () => ((alertsOn = false), new Response(null, { status: 204 })),
    [`POST /trips/${ID}/email`]: () =>
      emailRefused ? json({ error: { code: 'EMAIL_NOT_ALLOWED', message: 'x' } }, 422) : ((emailOn = true), new Response(null, { status: 201 })),
    [`DELETE /trips/${ID}/email`]: () => ((emailOn = false), new Response(null, { status: 204 })),
    [`GET /trips/${ID}`]: () => json(ownerView(alertsOn)),
    'POST /trips': () => json({ tripId: ID, ownerToken: TOKEN, ownerUrl: '', familyUrl: '', trip: ownerView(false) }, 201),
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? 'GET'} ${new URL(url, 'http://x').pathname}`;
    calls.push({ key, init });
    return routes[key]!();
  }));
  vi.stubGlobal('Notification', { requestPermission: async () => permission, get permission() { return permission === 'granted' ? 'granted' : 'default'; } });
  vi.stubGlobal('PushManager', class {});
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { getRegistration: async () => ({ pushManager: { getSubscription: async () => (subscribe.mock.calls.length ? sub : null), subscribe } }) },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <I18nProvider lang="en">
        <App />
      </I18nProvider>
    </MemoryRouter>,
  );

describe('turn on alerts (S4)', () => {
  it('subscribes this phone, saves it on the trip with the owner token, then shows the status', async () => {
    renderAt(`/setup/alerts?t=${ID}`);
    fireEvent.click(screen.getByRole('button', { name: 'Allow alerts on this phone' }));
    expect(await screen.findByRole('heading', { name: "Watching. Trains haven't started yet." })).toBeTruthy();
    expect(subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: expect.any(Uint8Array) });
    const post = calls.find((c) => c.key === `POST /trips/${ID}/push`)!;
    expect(JSON.parse(String(post.init.body))).toEqual(sub.toJSON());
    expect((post.init.headers as Record<string, string>)['x-owner-token']).toBe(TOKEN);
    expect(screen.getAllByText('Alerts are on for this trip.').length).toBeGreaterThan(0); // toast + switch
  });

  it('explains how to unblock when permission is refused, and still offers the status', async () => {
    permission = 'denied';
    renderAt(`/setup/alerts?t=${ID}`);
    fireEvent.click(screen.getByRole('button', { name: 'Allow alerts on this phone' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/blocked for this site/);
    expect(calls.some((c) => c.key.startsWith('POST'))).toBe(false);
    expect(screen.getByRole('link', { name: 'Go to my status' }).getAttribute('href')).toBe(`/t/${ID}`);
  });

  it('status page switch turns alerts on and off for this phone', async () => {
    renderAt(`/t/${ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on alerts' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off alerts' }));
    expect(await screen.findByRole('button', { name: 'Turn on alerts' })).toBeTruthy();
    const del = calls.find((c) => c.key === `DELETE /trips/${ID}/push`)!;
    expect(JSON.parse(String(del.init.body))).toEqual({ endpoint: sub.toJSON().endpoint });
  });

  it('status page adds an email, explains a refusal without losing the address, and stops emails', async () => {
    renderAt(`/t/${ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Email me too' }));
    const box = screen.getByLabelText('Your email') as HTMLInputElement;
    fireEvent.change(box, { target: { value: 'a@example.com' } });
    emailRefused = true;
    fireEvent.click(screen.getByRole('button', { name: 'Send me emails' }));
    expect(await screen.findByText(/can't email that address yet/)).toBeTruthy();
    expect(box.value).toBe('a@example.com');
    emailRefused = false;
    fireEvent.click(screen.getByRole('button', { name: 'Send me emails' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Stop emails' }));
    expect(await screen.findByRole('button', { name: 'Email me too' })).toBeTruthy();
    const post = calls.find((c) => c.key === `POST /trips/${ID}/email`)!;
    expect(JSON.parse(String(post.init.body))).toEqual({ email: 'a@example.com' });
    expect((post.init.headers as Record<string, string>)['x-owner-token']).toBe(TOKEN);
  });

  it('a phone that already allowed alerts skips the alerts screen: new trips are on by default', async () => {
    sessionStorage.setItem('cnj.draft', JSON.stringify({
      train1: '99901', board: 'LKO', date: '2026-12-18', train2: '99902', alight: 'BPL', extraBufferMin: 0, linkedPnr: 'UNSURE', ticketStatus2: 'CONFIRMED',
      idemKey: 'k3y-abcdefghijklmnop', optionId: 'NDLS>NDLS', preview: { options: [] },
    }));
    renderAt('/setup/options');
    fireEvent.click(screen.getByRole('button', { name: 'Start watching' }));
    expect(await screen.findByRole('heading', { name: "Watching. Trains haven't started yet." })).toBeTruthy();
    expect(calls.some((c) => c.key === `POST /trips/${ID}/push`)).toBe(true);
    expect(screen.getByRole('button', { name: 'Turn off alerts' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Turn on alerts' })).toBeNull();
  });
});
