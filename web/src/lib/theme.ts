import { useState } from 'react';

type Theme = 'light' | 'dark';
const STORE = 'cnj.theme';

/** Before the first paint: the theme chosen on this phone, else the phone's own. (The CSP allows no inline script.) */
export function initTheme() {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(STORE);
  } catch {
    /* storage blocked: follow the phone */
  }
  const dark = saved ? saved === 'dark' : !!window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

export function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'));
  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    setTheme(next);
    try {
      localStorage.setItem(STORE, next);
    } catch {
      /* not saved, still switches */
    }
  };
  return [theme, toggle];
}
