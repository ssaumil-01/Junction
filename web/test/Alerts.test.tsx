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
const sub = { toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'p', auth: 'a' } }) };
const subscribe = vi.fn(async () => sub);

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(`cnj:owner:${ID}`, TOKEN);
  calls = [];
  permission = 'granted';
  subscribe.mockClear();
  const routes: Record<string, () => Response> = {
    'GET /config/public': () => json({ vapidPublicKey: 'BAAA', provider: 'railradar', replay: false }),
    [`POST /trips/${ID}/push`]: () => new Response(null, { status: 201 }),
    [`GET /trips/${ID}`]: () => json(view('NOT_STARTED', { owner: { extraBufferMin: 0, linkedPnr: 'UNSURE', ticketStatus2: 'CONFIRMED', alerts: { push: false, email: false } } })),
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? 'GET'} ${new URL(url, 'http://x').pathname}`;
    calls.push({ key, init });
    return routes[key]!();
  }));
  vi.stubGlobal('Notification', { requestPermission: async () => permission });
  vi.stubGlobal('PushManager', class {});
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { getRegistration: async () => ({ pushManager: { getSubscription: async () => null, subscribe } }) },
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
    expect(screen.getByText('Alerts are on for this trip.')).toBeTruthy();
  });

  it('explains how to unblock when permission is refused, and still offers the status', async () => {
    permission = 'denied';
    renderAt(`/setup/alerts?t=${ID}`);
    fireEvent.click(screen.getByRole('button', { name: 'Allow alerts on this phone' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/blocked for this site/);
    expect(calls.some((c) => c.key.startsWith('POST'))).toBe(false);
    expect(screen.getByRole('link', { name: 'Go to my status' }).getAttribute('href')).toBe(`/t/${ID}`);
  });

  it('owner status page offers alerts when none are set', async () => {
    renderAt(`/t/${ID}`);
    const link = await screen.findByRole('link', { name: 'Turn on alerts' });
    expect(link.getAttribute('href')).toBe(`/setup/alerts?t=${ID}`);
  });
});
