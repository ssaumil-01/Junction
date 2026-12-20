import { useState } from 'react';
import { ApiErr } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { disablePush, enablePush } from '../lib/push';
import { ownerToken } from '../lib/store';
import { useErrorText } from '../lib/ui';
import { Icon } from './Icon';

/** S5 owner control "Alerts: On/Off" (APP_FLOW), always shown while the trip is live. */
export function AlertsSwitch({ tripId, on, onChanged }: { tripId: string; on: boolean; onChanged: () => void }) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function toggle() {
    const token = ownerToken(tripId);
    if (!token) return;
    setBusy(true);
    setMsg(null);
    try {
      if (on) await disablePush(tripId, token);
      else {
        const r = await enablePush(tripId, token);
        if (r !== 'ok') return setMsg(t(r === 'denied' ? 'alerts_blocked' : 'alerts_unsupported'));
      }
      onChanged();
    } catch (e) {
      const x = e instanceof ApiErr ? e : new ApiErr('INTERNAL', String(e));
      setMsg(errorText(x.code, x.message));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="alerts-row" data-on={on}>
      <p>
        <Icon name="bell" />
        <span role="status">{t(on ? 'alerts_on' : 'alerts_off')}</span>
      </p>
      <button type="button" className="btn btn-small" onClick={toggle} disabled={busy} aria-busy={busy || undefined}>
        {t(on ? 'alerts_turn_off' : 'alerts_turn_on')}
      </button>
      {msg && (
        <p className="alert" role="alert">
          {msg}
        </p>
      )}
    </div>
  );
}
