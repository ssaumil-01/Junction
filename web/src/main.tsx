import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { I18nProvider } from './lib/i18n';
import { initTheme } from './lib/theme';
import './styles/tokens.css';
import './styles/base.css';

initTheme();

// Every release has its own service worker file name, so no cache in between can hand out an old one (see vite.config.ts).
const VERSION = import.meta.env.VITE_APP_VERSION;
const sw = navigator.serviceWorker;
const worker = (v: string) => `/sw-${v}.js`;
if (import.meta.env.PROD) void sw?.register(worker(VERSION)).catch(() => undefined);

/** Is there a newer release? Its worker saves the new pages first, so the reload shows them even on slow data. */
async function moveToLatest() {
  const page = await fetch('/', { cache: 'no-store' }).then((r) => (r.ok ? r.text() : ''), () => '');
  const latest = page.match(/name="version" content="([\w-]+)"/)?.[1];
  if (!latest || latest === VERSION) return;
  // Never under someone's fingers: if they are typing, the next open shows the new release.
  const reload = () => !document.activeElement?.matches('input') && window.location.reload();
  if (!sw || sw.controller?.scriptURL.endsWith(worker(latest))) return reload();
  sw.addEventListener('controllerchange', reload, { once: true });
  await sw.register(worker(latest)).catch(() => undefined);
}
if (import.meta.env.PROD) {
  void moveToLatest();
  // Phones keep a tab open for days: look again when it comes back.
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void moveToLatest());
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <I18nProvider>
        <App />
      </I18nProvider>
    </BrowserRouter>
  </StrictMode>,
);
