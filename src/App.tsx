import { lazy, Suspense, useEffect, useState } from 'react';
import { AppShell } from './components/AppShell';

const FoundationWorkbench = lazy(() =>
  import('./components/FoundationWorkbench').then((m) => ({ default: m.FoundationWorkbench })),
);

function useHash(): string {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const on = () => setHash(window.location.hash);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return hash;
}

export default function App() {
  const hash = useHash();
  if (hash === '#/foundation') {
    return (
      <Suspense fallback={null}>
        <FoundationWorkbench />
      </Suspense>
    );
  }
  return <AppShell />;
}
