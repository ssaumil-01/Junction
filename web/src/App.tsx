import { lazy, Suspense, useEffect } from 'react';
import { Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { DraftProvider } from './lib/draft';
import { flushDeletes } from './lib/store';
import { ToastProvider } from './lib/ui';
import { Decide } from './pages/Decide';
import { Home } from './pages/Home';
import { NotFound } from './pages/NotFound';
import { PlanB } from './pages/PlanB';
import { SetupChange } from './pages/SetupChange';
import { SetupAlerts } from './pages/SetupAlerts';
import { SetupOptions } from './pages/SetupOptions';
import { Trip } from './pages/Trip';
import { Trips } from './pages/Trips';

const Tokens = import.meta.env.DEV ? lazy(() => import('./pages/Tokens').then((m) => ({ default: m.Tokens }))) : null;

export function App() {
  // A delete whose Undo window ended after the tab closed is sent on the next visit.
  useEffect(() => {
    void flushDeletes();
  }, []);
  return (
    <ToastProvider>
      <DraftProvider>
        <Layout>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/setup/change" element={<SetupChange />} />
            <Route path="/setup/options" element={<SetupOptions />} />
            <Route path="/setup/alerts" element={<SetupAlerts />} />
            <Route path="/trips" element={<Trips />} />
            <Route path="/t/:tripId" element={<Trip />} />
            <Route path="/t/:tripId/plan-b" element={<PlanB />} />
            <Route path="/t/:tripId/decide" element={<Decide />} />
            {Tokens && (
              <Route
                path="/dev/tokens"
                element={
                  <Suspense fallback={null}>
                    <Tokens />
                  </Suspense>
                }
              />
            )}
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Layout>
      </DraftProvider>
    </ToastProvider>
  );
}
