import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { I18nProvider } from './lib/i18n';
import './styles/tokens.css';
import './styles/base.css';

// A new version reloads the page as soon as its service worker takes over (the setup draft is in sessionStorage).
registerSW({
  immediate: true,
  // Phones keep a tab open for days without reloading it: look for a new version whenever the tab comes back.
  onRegisteredSW(_url, reg) {
    if (reg) document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void reg.update());
  },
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
