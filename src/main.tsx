import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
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
import { startNativeOrtBridge } from './lib/inference/native-backend';
import { subscribeBackendReports } from './lib/inference/backend-plan';
import { startGpuPrefResponder } from './lib/inference/compute-pref';
import { useAppStore } from './lib/state/store';
import { startUpdateChecks } from './lib/offline/app-updates';
import '@fontsource-variable/inter/wght.css';
import './index.css';

// First, so errors while the rest starts are recorded too (Settings, Crash reports).
startCrashReporting(toast);
// Desktop: say so when the app could not use its local address (limited mode).
startDesktopNotices(toast);
initTheme();
// Desktop app only: the inference worker runs segmentation models with native ONNX Runtime
// through this window; the status bar says whether that runtime loaded.
startNativeOrtBridge({ onStatus: (s) => useAppStore.getState().setNativeOrt(s) });
// Which backend each model kind ended up on (GPU, WebGPU or the CPU, and why), from every worker:
// Settings › Compute and the status bar show it.
subscribeBackendReports((r) => useAppStore.getState().setBackendReport(r));
// Settings › Compute › Graphics card (Automatic or Off): workers ask this window for it.
startGpuPrefResponder();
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
// The service worker and a waiting version are watched outside React: a release that throws while
// rendering can still be replaced ("Reload app" on the error screen lets the waiting version in).
startUpdateChecks();
// Can this window save files? Asked now; the storage strip appears when the answer comes (StorageNotice).
void probeStorage();

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element in index.html');

// At once: nothing waits for the storage check (waiting delayed the first frame past the page's
// load, so an address change made right after load could be lost; see useNav).
createRoot(container).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
);
