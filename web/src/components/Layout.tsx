import { useEffect, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useI18n, type Lang } from '../lib/i18n';

const LANGS: { code: Lang; label: string; name: string }[] = [
  { code: 'en', label: 'EN', name: 'English' },
  { code: 'hi', label: 'हिं', name: 'हिन्दी' },
];

export function Layout({ children }: { children: ReactNode }) {
  const { lang, setLang, t } = useI18n();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  // Each screen starts at its top, not where the last one was scrolled to.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  // A page opened straight from a shared link has no page of ours to go back to: go to the start instead.
  const back = () => (window.history.state?.idx > 0 ? navigate(-1) : navigate('/'));
  return (
    <div className="page">
      <header className="topbar">
        {pathname === '/' ? (
          <Link to="/" className="brand">
            {t('app_name')}
          </Link>
        ) : (
          <button type="button" className="back" onClick={back}>
            <span aria-hidden="true">‹</span> {t('back')}
          </button>
        )}
        <div className="lang" role="group" aria-label={t('lang_label')}>
          {LANGS.map((l) => (
            <button key={l.code} type="button" lang={l.code} aria-label={`${l.label}, ${l.name}`} aria-pressed={lang === l.code} onClick={() => setLang(l.code)}>
              {l.label}
            </button>
          ))}
        </div>
      </header>
      <main className="stack">
        {children}
      </main>
      <footer className="footer">
        <p>{t('disclaimer')}</p>
        <p className="version">v{import.meta.env.VITE_APP_VERSION}</p>
      </footer>
    </div>
  );
}
