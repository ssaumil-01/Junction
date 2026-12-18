import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Preview, PreviewRequest, Train, TripChoices } from './api';
import { istDate } from './time';

// The setup form across /, /setup/change and /setup/options. Kept in sessionStorage so the back
// gesture or a reload never loses what the user typed.
export type Draft = {
  train1: string; board: string; date: string; train2: string; alight: string;
  t1?: Train; t2?: Train; preview?: Preview; optionId?: string;
  extraBufferMin: TripChoices['extraBufferMin']; linkedPnr: TripChoices['linkedPnr']; ticketStatus2: TripChoices['ticketStatus2'];
  idemKey: string; // one per setup, so a retried "Start watching" never makes two trips
};

const KEY = 'cnj.draft';
const newKey = () => crypto.randomUUID().replace(/-/g, '');
export const emptyDraft = (): Draft => ({
  train1: '', board: '', date: istDate(), train2: '', alight: '',
  extraBufferMin: 0, linkedPnr: 'UNSURE', ticketStatus2: 'CONFIRMED', idemKey: newKey(),
});

function load(): Draft {
  try {
    const d = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Draft | null;
    if (d?.idemKey) return d;
  } catch {
    /* start fresh */
  }
  return emptyDraft();
}

export const requestOf = (d: Draft): PreviewRequest => ({
  leg1: { trainNo: d.train1, boardStn: d.board, boardDate: d.date },
  leg2: { trainNo: d.train2, alightStn: d.alight },
});

type Ctx = { draft: Draft; update: (p: Partial<Draft>) => void; reset: () => void };
const DraftCtx = createContext<Ctx | null>(null);

export function DraftProvider({ children }: { children: ReactNode }) {
  const [draft, setDraft] = useState<Draft>(load);
  useEffect(() => {
    try {
      sessionStorage.setItem(KEY, JSON.stringify(draft));
    } catch {
      /* not kept */
    }
  }, [draft]);
  const update = useCallback((p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p })), []);
  const reset = useCallback(() => setDraft(emptyDraft()), []);
  return <DraftCtx.Provider value={{ draft, update, reset }}>{children}</DraftCtx.Provider>;
}

export function useDraft(): Ctx {
  const c = useContext(DraftCtx);
  if (!c) throw new Error('useDraft outside DraftProvider');
  return c;
}
