import { useState, type FormEvent } from 'react';
import { ApiErr, call } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { ownerToken } from '../lib/store';
import { useErrorText, useToast } from '../lib/ui';
import { Icon } from './Icon';

/** Optional emails next to phone alerts (APP_FLOW S4/S5): a quiet link that opens one field, or "on" with a stop button. */
export function EmailAlerts({ tripId, on, onChanged }: { tripId: string; on: boolean; onChanged: () => void }) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function save(method: 'POST' | 'DELETE') {
    setBusy(true);
    setMsg(null);
    try {
      await call(`/trips/${tripId}/email`, { method, ownerToken: ownerToken(tripId) ?? undefined, ...(method === 'POST' ? { body: { email: email.trim() } } : {}) });
      if (method === 'POST') toast({ text: t('email_sent'), ms: 6000 });
      setOpen(false);
      onChanged();
    } catch (e) {
      const x = e instanceof ApiErr ? e : new ApiErr('INTERNAL', String(e));
      setMsg(errorText(x.code, x.message));
    } finally {
      setBusy(false);
    }
  }

  if (on) {
    return (
      <div className="alerts-row" data-on="true">
        <p>
          <Icon name="mail" />
          <span role="status">{t('email_on')}</span>
        </p>
        <button type="button" className="btn btn-small" onClick={() => save('DELETE')} disabled={busy}>
          {t('email_stop')}
        </button>
        {msg && <p className="alert" role="alert">{msg}</p>}
      </div>
    );
  }
  if (!open) {
    return (
      <div className="email-alerts">
        <button type="button" className="link" onClick={() => setOpen(true)}>
          <Icon name="mail" />
          {t('email_add')}
        </button>
      </div>
    );
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void save('POST');
  };
  return (
    <form className="email-alerts" onSubmit={submit}>
      <div className="field">
        <label htmlFor="email">{t('email_label')}</label>
        <input id="email" type="email" autoComplete="email" enterKeyHint="send" required autoFocus maxLength={254} value={email}
          aria-invalid={msg ? true : undefined} aria-describedby="email-msg" onChange={(e) => setEmail(e.target.value)} />
        <p id="email-msg" className={msg ? 'error' : 'hint'} aria-live="polite">{msg ?? t('email_hint')}</p>
      </div>
      <button type="submit" className="btn btn-small" disabled={busy} aria-busy={busy || undefined}>
        {t('email_send')}
      </button>
      <button type="button" className="link" onClick={() => setOpen(false)}>
        {t('email_cancel')}
      </button>
    </form>
  );
}
