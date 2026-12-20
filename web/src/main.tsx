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
if (import.meta.env.PROD) void navigator.serviceWorker?.register(`/sw-${import.meta.env.VITE_APP_VERSION}.js`).catch(() => undefined);

// Phones keep a tab open for days: when it comes back, reload if the site has moved on to another release.
const myScript = document.querySelector('script[type="module"][src^="/assets/"]')?.getAttribute('src');
document.addEventListener('visibilitychange', async () => {
  if (!myScript || document.visibilityState !== 'visible') return;
  const page = await fetch('/', { cache: 'no-store' }).then((r) => (r.ok ? r.text() : ''), () => '');
  if (page.includes('src="/assets/') && !page.includes(myScript)) window.location.reload();
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <I18nProvider>
        <App />
      </I18nProvider>
    </BrowserRouter>
  </StrictMode>,
);
