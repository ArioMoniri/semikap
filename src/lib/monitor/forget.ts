/**
 * Monitoring's Forget records asks first (components/MonitoringPanel.tsx),
 * in the app (lib/ui/ask.ts): the macOS desktop app answers
 * `window.confirm` with Cancel at once without showing it (#234).
 */

import { ask } from '../ui/ask';
import { count } from '../ui/format';

/** Resolves to true to forget the records: at once when there are none. */
export async function askToForgetRecords(n: number): Promise<boolean> {
  if (n === 0) return true;
  return ask({
    id: 'forget-records',
    title: `Forget ${count(n, 'record')} on this device?`,
    description:
      'The audit log keeps a record that they were removed (count and hash, no content). Import the file again to get them back.',
    confirmLabel: 'Forget records',
  });
}
