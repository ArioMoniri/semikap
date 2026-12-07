import { asBytes } from '../../types';
import { saveBytes } from '../fs/filesystem';
import { buildCrashReport } from './crash-log';

/** The crash report as pretty JSON, for saving or copying. */
export function crashReportText(): string {
  return `${JSON.stringify(buildCrashReport(), null, 2)}\n`;
}

/** Save the crash report as a JSON file the user picks. */
export async function saveCrashReport(): Promise<boolean> {
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const bytes = asBytes(new TextEncoder().encode(crashReportText()));
  return saveBytes(bytes, `tamias-crash-report-${ts}.json`, 'TAMIAS crash report (JSON)', '.json');
}
