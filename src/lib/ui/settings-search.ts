/**
 * Settings' own search field (UX spec §3.6): filters the settings rows by
 * label, description and keywords, ranked as the command palette ranks them.
 * Local and synchronous: no request is made. Unit-tested in
 * tests/settings-search.test.ts.
 */

import { SETTINGS, scoreCommand, type Command, type SettingId } from './commands';
import { settingsGroupOf, settingsPlaceLabel, type SettingsPlace } from './settings-pages';
import { maxOf } from '../stats/extent';

export interface SettingHit {
  id: SettingId;
  label: string;
  description: string;
  /** Where the row is: "This computer › Storage". */
  path: string;
  place: SettingsPlace;
  score: number;
}

/** Weaker matches, or ones under this share of the best, are left out. */
const MIN_SCORE = 0.2;
const RELATIVE_CUT = 0.4;

/** Each row as a command, so the palette's ranking applies; its page and group names find it too. */
const ROWS: ReadonlyArray<{ row: (typeof SETTINGS)[number]; command: Command }> = SETTINGS.map((row) => ({
  row,
  command: {
    id: `setting:${row.id}`,
    title: row.label,
    description: row.description,
    group: 'settings',
    keywords: [row.section, settingsGroupOf(row.page).label, ...row.keywords],
    where: settingsPlaceLabel(row.page),
    action: { kind: 'setting', setting: row.id },
  },
}));

/** Matching rows, best first (registry order on ties); none for an empty query. */
export function searchSettings(query: string): SettingHit[] {
  if (!query.trim()) return [];
  const hits = ROWS.map(({ row, command }) => ({
    id: row.id,
    label: row.label,
    description: row.description,
    path: command.where,
    place: row.page,
    score: scoreCommand(command, query),
  })).filter((h) => h.score >= MIN_SCORE);
  const top = Math.max(0, maxOf(hits.map((h) => h.score)));
  return hits.filter((h) => h.score >= top * RELATIVE_CUT).sort((a, b) => b.score - a.score);
}
