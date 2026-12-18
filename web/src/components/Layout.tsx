import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useI18n, type Lang } from '../lib/i18n';

const LANGS: { code: Lang; label: string; name: string }[] = [
  { code: 'en', label: 'EN', name: 'English' },
  { code: 'hi', label: 'हिं', name: 'हिन्दी' },
];

export function Layout({ children }: { children: ReactNode }) {
  const { lang, setLang, t } = useI18n();
  return (
    <div className="page">
      <header className="topbar">
        <Link to="/" className="brand">
          {t('app_name')}
        </Link>
        <div className="lang" role="group" aria-label={t('lang_label')}>
          {LANGS.map((l) => (
            <button key={l.code} type="button" lang={l.code} aria-label={l.name} aria-pressed={lang === l.code} onClick={() => setLang(l.code)}>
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
      </footer>
    </div>
  );
}
