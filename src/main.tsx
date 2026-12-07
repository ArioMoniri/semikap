import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { UpdatePrompt } from './components/UpdatePrompt';
import { initTheme } from './lib/ui/theme';
import { startModelRegistrySync } from './lib/registry/sync';
import '@fontsource-variable/inter/wght.css';
import './index.css';

initTheme();
// Loaded models join the profile's registry; the open study and last model are remembered.
startModelRegistrySync();

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element in index.html');

createRoot(container).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
      <UpdatePrompt />
    </ErrorBoundary>
  </StrictMode>
);
