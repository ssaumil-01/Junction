import { useState } from 'react';
import { useI18n } from '../lib/i18n';

const SEEN = 'cnj.batteryTip';
const seen = () => {
  try {
    return localStorage.getItem(SEEN) !== null;
  } catch {
    return true; // can't remember "Got it", so don't nag on every visit
  }
};

/** Once per phone, while alerts are on. Chrome hides the phone's model, so every Android phone gets it and the text names the brands. */
export function BatteryTip() {
  const { t } = useI18n();
  const [show, setShow] = useState(() => /Android/i.test(navigator.userAgent) && !seen());
  if (!show) return null;
  return (
    <aside className="option">
      <p>{t('battery_tip')}</p>
      <button type="button" className="btn btn-small" onClick={() => (localStorage.setItem(SEEN, '1'), setShow(false))}>
        {t('battery_ok')}
      </button>
    </aside>
  );
}
