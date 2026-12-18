import { lazy, Suspense } from 'react';
import { Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { Home } from './pages/Home';
import { NotFound } from './pages/NotFound';

const Tokens = import.meta.env.DEV ? lazy(() => import('./pages/Tokens').then((m) => ({ default: m.Tokens }))) : null;

export function App() {
  return (
    <Layout>
      <Routes>
        <Route path="/" element={<Home />} />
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
  );
}
