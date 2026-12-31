/**
 * Settings' groups and pages (UX spec §3.6): the nav lists the groups under
 * small headings, each group is one screen, and a page is a section of its
 * group's screen. Addresses name either: `#/settings/general` opens the
 * General screen at the top, `#/settings/storage` opens This computer at
 * Storage. `#/settings` alone opens General (§3.7).
 *
 * Pure, so routing is unit-tested (tests/settings-pages.test.ts).
 */

export const SETTINGS_GROUPS = [
  {
    id: 'general',
    label: 'General',
    pages: [
      { id: 'appearance', label: 'Appearance' },
      { id: 'keyboard', label: 'Keyboard' },
      { id: 'labels', label: 'Labels' },
    ],
  },
  {
    id: 'computer',
    label: 'This computer',
    pages: [
      { id: 'compute', label: 'Compute' },
      { id: 'storage', label: 'Storage' },
      { id: 'viewer', label: 'Viewer tools' },
    ],
  },
  {
    id: 'privacy',
    label: 'Privacy',
    pages: [
      { id: 'network', label: 'Network' },
      { id: 'activity', label: 'Activity log' },
      { id: 'crash-reports', label: 'Crash reports' },
    ],
  },
  // One screen with no sections: the nav shows it as a single item.
  { id: 'about', label: 'About', pages: [] },
] as const;

type Group = (typeof SETTINGS_GROUPS)[number];
export type SettingsGroupId = Group['id'];
export type SettingsPageId = Group['pages'][number]['id'];
/** What a settings address names: a group (its screen) or a page (a section of one). */
export type SettingsPlace = SettingsGroupId | SettingsPageId;

export const DEFAULT_SETTINGS_PLACE: SettingsPlace = 'general';

/**
 * Other names for a place: the old nav's sections (Privacy and audit, About
 * and updates), row names people type, and plain synonyms. Lower case.
 */
const ALIASES: Readonly<Record<string, SettingsPlace>> = {
  'this-computer': 'computer',
  device: 'computer',
  machine: 'computer',
  theme: 'appearance',
  shortcuts: 'keyboard',
  keys: 'keyboard',
  'label-schema': 'labels',
  cpu: 'compute',
  'cpu-threads': 'compute',
  gpu: 'compute',
  webgpu: 'compute',
  'model-backends': 'compute',
  files: 'storage',
  offline: 'storage',
  'model-download-folder': 'storage',
  'huggingface-token': 'storage',
  ohif: 'viewer',
  'viewer-tools': 'viewer',
  'ohif-ai-tools': 'viewer',
  'privacy-and-audit': 'privacy',
  audit: 'activity',
  'audit-log': 'activity',
  'activity-log': 'activity',
  history: 'activity',
  crashes: 'crash-reports',
  errors: 'crash-reports',
  updates: 'about',
  'about-and-updates': 'about',
  version: 'about',
};

const GROUP_IDS: readonly string[] = SETTINGS_GROUPS.map((g) => g.id);
const PAGE_IDS: readonly string[] = SETTINGS_GROUPS.flatMap((g) => g.pages.map((p) => p.id));

export function isSettingsPlace(v: unknown): v is SettingsPlace {
  return typeof v === 'string' && (GROUP_IDS.includes(v) || PAGE_IDS.includes(v));
}

/** The place an address slug names (its id or an alias, any case), or null. */
export function resolveSettingsPlace(slug: string | null | undefined): SettingsPlace | null {
  if (!slug) return null;
  const s = slug.toLowerCase();
  if (isSettingsPlace(s)) return s;
  return Object.hasOwn(ALIASES, s) ? ALIASES[s]! : null;
}

/** The group a place belongs to (a group is its own). */
export function settingsGroupOf(place: SettingsPlace): Group {
  return SETTINGS_GROUPS.find((g) => g.id === place || g.pages.some((p) => p.id === place))!;
}

/** "This computer › Storage"; a group alone is its label. */
export function settingsPlaceLabel(place: SettingsPlace): string {
  const g = settingsGroupOf(place);
  const page = (g.pages as ReadonlyArray<{ id: string; label: string }>).find((p) => p.id === place);
  return page ? `${g.label} › ${page.label}` : g.label;
}

/** DOM id of a group's screen or a page's section. */
export const settingsSectionId = (place: SettingsPlace) => `settings-${place}`;
