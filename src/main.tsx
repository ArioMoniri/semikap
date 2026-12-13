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
import { startResultsSync } from './lib/state/results-sync';
import { migrateSharedProfileData } from './lib/state/profile-migration';
import { removeLegacyExampleFolders } from './lib/fs/legacy-cleanup';
import { probeStorage } from './lib/fs/storage-probe';
import { pruneStaleCachesAtStartup } from './lib/offline/assets';
import '@fontsource-variable/inter/wght.css';
import './index.css';

// First, so errors while the rest starts are recorded too (Settings, Crash reports).
startCrashReporting(toast);
// Desktop: say so when the app could not use its local address (limited mode).
startDesktopNotices(toast);
initTheme();
// Loaded models join the profile's registry; the open study and last model are remembered.
startModelRegistrySync();
// Recent files and stored foundation models used to be shared: they become the Local profile's (once).
void migrateSharedProfileData();
// A profile change closes the study and unloads the models: nothing leaks to the next user.
// Each profile sees its own recent files and foundation-model state.
startProfileSwitchReset();
// Results another tab of the same profile writes show here too.
startResultsSync();
// The pathology example kit comes with the app now: drop the copy older versions downloaded.
void removeLegacyExampleFolders();
// Offline copies of the viewer and model runtime from an earlier version are no longer needed.
window.setTimeout(() => void pruneStaleCachesAtStartup(), 5_000);

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element in index.html');

const root = createRoot(container);
const mount = () =>
  root.render(
    <StrictMode>
      <ErrorBoundary>
        <App />
        <UpdatePrompt />
      </ErrorBoundary>
    </StrictMode>
  );
// Can this window save files? The answer takes a few milliseconds and decides whether the first
// frame has the storage strip; waiting for it (0.4 s at most) keeps the page from jumping later.
void Promise.race([probeStorage(), new Promise((resolve) => window.setTimeout(resolve, 400))]).then(mount, mount);
