import { useCallback, useEffect, useState } from 'react';
import { getHealth } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { formatTime } from '../lib/time';

type HealthState = { kind: 'checking' } | { kind: 'ok'; time: string } | { kind: 'down' };

export function Home() {
  const { t, lang } = useI18n();
  const [health, setHealth] = useState<HealthState>({ kind: 'checking' });

  const check = useCallback(() => {
    setHealth({ kind: 'checking' });
    getHealth()
      .then((h) => setHealth(h.ok ? { kind: 'ok', time: h.time } : { kind: 'down' }))
      .catch(() => setHealth({ kind: 'down' }));
  }, []);

  useEffect(check, [check]);

  return (
    <>
      <h1>{t('hero')}</h1>

      <section aria-labelledby="how" className="card">
        <h2 id="how" style={{ marginBottom: 'var(--s4)' }}>
          {t('how_title')}
        </h2>
        <ol className="steps">
          <li>{t('how_1')}</li>
          <li>{t('how_2')}</li>
          <li>{t('how_3')}</li>
        </ol>
      </section>

      <p className="meta" role="status">
        <span className="dot" data-tone={health.kind === 'ok' ? 'ok' : health.kind === 'down' ? 'risk' : undefined} aria-hidden="true" />
        {health.kind === 'checking' && t('health_checking')}
        {health.kind === 'ok' && t('health_ok', { time: formatTime(health.time, lang) })}
        {health.kind === 'down' && (
          <>
            {t('health_down')}
            <button type="button" className="btn" onClick={check}>
              {t('retry')}
            </button>
          </>
        )}
      </p>
    </>
  );
}
