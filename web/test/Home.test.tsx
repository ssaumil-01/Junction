// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { App } from '../src/App';
import { I18nProvider, type Lang } from '../src/lib/i18n';
import { formatTime } from '../src/lib/time';

const renderApp = (lang: Lang = 'en', path = '/') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <I18nProvider lang={lang}>
        <App />
      </I18nProvider>
    </MemoryRouter>,
  );

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const okFetch = () =>
  vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, version: 'dev', time: '2026-12-18T15:42:00Z' }), { status: 200 }));

describe('Home', () => {
  it('shows the service as OK with the IST check time', async () => {
    vi.stubGlobal('fetch', okFetch());
    renderApp();
    expect(await screen.findByText('Service OK · checked 9:12 pm')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/Changing trains/);
  });

  it('shows a plain error and retries when the service is down', async () => {
    const f = vi.fn().mockRejectedValueOnce(new Error('offline'));
    f.mockResolvedValue(new Response(JSON.stringify({ ok: true, version: 'dev', time: '2026-12-18T15:42:00Z' })));
    vi.stubGlobal('fetch', f);
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/Service OK/)).toBeTruthy();
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('switches to Hindi and sets the page language', async () => {
    vi.stubGlobal('fetch', okFetch());
    renderApp();
    fireEvent.click(screen.getByRole('button', { name: 'हिन्दी' }));
    expect(document.documentElement.lang).toBe('hi');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/ट्रेन/);
    expect(screen.getByRole('button', { name: 'हिन्दी' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('unknown paths show the not-found page with a way home', () => {
    vi.stubGlobal('fetch', okFetch());
    renderApp('en', '/nowhere');
    expect(screen.getByRole('link', { name: 'Go to the start' })).toBeTruthy();
  });
});

describe('formatTime', () => {
  it('formats IST in 12-hour time across midnight', () => {
    expect(formatTime('2026-12-18T19:45:00Z', 'en')).toBe('1:15 am');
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
