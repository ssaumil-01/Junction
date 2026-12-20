import { useEffect, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useI18n, type Lang } from '../lib/i18n';
import { useTheme } from '../lib/theme';
import { Icon } from './Icon';

const LANGS: { code: Lang; label: string; name: string }[] = [
  { code: 'en', label: 'EN', name: 'English' },
  { code: 'hi', label: 'हिं', name: 'हिन्दी' },
];

export function Layout({ children }: { children: ReactNode }) {
  const { lang, setLang, t } = useI18n();
  const [theme, toggleTheme] = useTheme();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  // Each screen starts at its top, not where the last one was scrolled to.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  // A page opened straight from a shared link has no page of ours to go back to: go to the start instead.
  const back = () => (window.history.state?.idx > 0 ? navigate(-1) : navigate('/'));
  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-in">
          {pathname === '/' ? (
            <Link to="/" className="brand">
              <svg viewBox="0 0 64 64" aria-hidden="true" fill="none" strokeWidth="8" strokeLinecap="round">
                <path d="M16 10 32 36" stroke="#fff" />
                <path d="M48 10 32 36v20" stroke="#5fd9c3" />
              </svg>
              {t('app_name')}
            </Link>
          ) : (
            <button type="button" className="back" onClick={back}>
              <Icon name="back" /> {t('back')}
            </button>
          )}
          <button type="button" className="theme" onClick={toggleTheme} aria-label={t(theme === 'dark' ? 'theme_light' : 'theme_dark')}>
            <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
          </button>
          <div className="lang" role="group" aria-label={t('lang_label')}>
            {LANGS.map((l) => (
              <button key={l.code} type="button" lang={l.code} aria-label={`${l.label}, ${l.name}`} aria-pressed={lang === l.code} onClick={() => setLang(l.code)}>
                {l.label}
              </button>
            ))}
          </div>
        </div>
      </header>
      <main className="page">{children}</main>
      <footer className="footer">
        <p>{t('disclaimer')}</p>
        <p>v{import.meta.env.VITE_APP_VERSION}</p>
      </footer>
    </div>
  );
}
