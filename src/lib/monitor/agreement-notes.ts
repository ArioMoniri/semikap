/**
 * Cautions shown on Monitor › Agreement next to the measures (#263): two ways
 * the agreement can read higher than the AI's accuracy.
 *
 * - Readers who saw the AI result before reading tend to agree with it
 *   (automation bias), so agreement with their reads is pushed up.
 * - Adjudicated truth that exists for only some exams is a selected subset
 *   (often the discordant ones): agreement on it does not describe all exams
 *   (partial verification).
 */

import type { ReferenceKind } from './concordance';
import type { MonitorRecord } from './schema';

const pct = (x: number, n: number) => `${Math.round((100 * x) / n)}%`;

export function agreementCautions(records: readonly MonitorRecord[], reference: ReferenceKind): string[] {
  const out: string[] = [];
  if (records.length === 0) return out;
  if (reference === 'read') {
    const withRead = records.filter((r) => r.read !== undefined);
    const shown = withRead.filter((r) => r.aiShownToReader === true).length;
    const unknown = withRead.filter((r) => r.aiShownToReader === undefined).length;
    if (shown > 0) {
      out.push(
        `Readers saw the AI result before reading for ${shown} of ${withRead.length} exams (${pct(shown, withRead.length)})` +
          `${unknown > 0 ? `; not recorded for ${unknown}` : ''}. Agreement with their reads may be higher than the AI's accuracy.`,
      );
    }
  } else {
    const withTruth = records.filter((r) => r.truth !== undefined).length;
    if (withTruth < records.length) {
      out.push(
        `Adjudicated truth exists for ${withTruth} of ${records.length} exams. If these exams were chosen (for example, only the ` +
          'discordant ones), agreement on them is biased and does not describe all exams.',
      );
    }
  }
  return out;
}
