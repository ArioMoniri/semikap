import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { UpdatePrompt } from './components/UpdatePrompt';
import { toast } from './components/ui/Toast';
import { initTheme } from './lib/ui/theme';
import { startCrashReporting, startDesktopNotices } from './lib/diagnostics/startup';
import { startModelRegistrySync } from './lib/registry/sync';
import { startProfileSwitchReset } from './lib/state/profile-switch';
import '@fontsource-variable/inter/wght.css';
import './index.css';

// First, so errors while the rest starts are recorded too (Settings, Crash reports).
startCrashReporting(toast);
// Desktop: say so when the app could not use its local address (limited mode).
startDesktopNotices(toast);
initTheme();
// Loaded models join the profile's registry; the open study and last model are remembered.
startModelRegistrySync();
// A profile change closes the study and unloads the model: nothing leaks to the next user.
startProfileSwitchReset();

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
