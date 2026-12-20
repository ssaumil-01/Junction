import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useI18n } from './i18n';
import { flushDeletes, markDelete, unmarkDelete } from './store';

type Toast = { text: string; action?: { label: string; run: () => void }; ms: number };
const ToastCtx = createContext<(t: Toast) => void>(() => {});

/** One toast at a time, bottom of the screen, above the phone's gesture bar. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<(Toast & { id: number }) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const show = useCallback((t: Toast) => {
    clearTimeout(timer.current);
    const id = Date.now();
    setToast({ ...t, id });
    timer.current = setTimeout(() => setToast((c) => (c?.id === id ? null : c)), t.ms);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      <div className="toast-slot" role="status" aria-live="polite">
        {toast && (
          <div className="toast" key={toast.id}>
            <span>{toast.text}</span>
            {toast.action && (
              <button
                type="button"
                className="toast-action"
                onClick={() => {
                  toast.action!.run();
                  setToast(null);
                }}
              >
                {toast.action.label}
              </button>
            )}
          </div>
        )}
      </div>
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);

const UNDO_MS = 5_000;

/** Deletes a trip for good, after 5 s to change your mind. */
export function useDeleteTrip() {
  const { t } = useI18n();
  const toast = useToast();
  return (id: string) => {
    markDelete(id);
    const timer = setTimeout(() => void flushDeletes(), UNDO_MS);
    toast({ text: t('toast_deleted'), ms: UNDO_MS, action: { label: t('undo'), run: () => (clearTimeout(timer), unmarkDelete(id)) } });
  };
}

/** navigate() inside a View Transition where the browser has one and motion is welcome. */
export function useGo() {
  const navigate = useNavigate();
  return useCallback(
    (to: string, opts?: { replace?: boolean }) => {
      const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
      const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (!doc.startViewTransition || calm) return navigate(to, opts);
      doc.startViewTransition(() => flushSync(() => navigate(to, opts)));
    },
    [navigate],
  );
}

/** "Bengaluru (SBC)", or just the code when we don't know the name. */
export const stn = (code: string, names: Record<string, string> = {}) => (names[code] ? `${names[code]} (${code})` : code);

/** A plain line for any API error, in the user's language (APP_FLOW validation table). */
export function useErrorText() {
  const { t, lang } = useI18n();
  return useCallback(
    (code: string, apiMessage: string) => {
      switch (code) {
        case 'OFFLINE': return t('err_offline');
        case 'RATE_LIMITED': return t('err_rate');
        case 'UPSTREAM_UNAVAILABLE': return t('err_upstream');
        case 'NO_CONNECTION_POINT': return t('err_no_point');
        case 'IMPOSSIBLE_ON_SCHEDULE': return t('err_impossible');
        case 'SAME_TRAIN': return t('err_same');
        case 'PNR_NOT_FOUND': return t('err_pnr');
        case 'UNAUTHORIZED': return t('err_view_only');
        case 'LIMIT_REACHED': return t('err_limit');
        case 'CAPACITY_REACHED': return t('err_capacity');
        case 'EMAIL_NOT_ALLOWED': return t('err_email_not_allowed');
        // Field errors carry station names from the server; English only for now.
        case 'VALIDATION': return lang === 'en' ? apiMessage : t('err_check');
        default: return t('err_generic');
      }
    },
    [t, lang],
  );
}
