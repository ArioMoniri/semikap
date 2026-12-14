/**
 * Lexicon for rule-based report labelling: the findings to look for (with
 * synonyms and exclusions) and the trigger terms that change what a mention
 * means, in the spirit of NegEx (Chapman et al. 2001) and pyConText (Harkema
 * et al. 2009):
 *
 *  - negation: "no", "without", "no evidence of" (before the finding); "is not
 *    seen", "has resolved" (after it);
 *  - uncertainty: "possible", "cannot exclude" (before); "cannot be excluded"
 *    (after);
 *  - historical: "prior", "history of", "old";
 *  - pseudo-triggers: phrases that contain a trigger word but do not negate
 *    ("not only", "gram negative"), skipped; `stable` pseudo-triggers ("no
 *    change", "no increase") mean the finding is present and unchanged;
 *  - termination: words that end a trigger's scope ("but", "however").
 *
 * Users can extend or replace the default lexicon with JSON
 * (`tamias.report-lexicon.v1`) or a CSV. Pure.
 */

import { parseCsvLines } from './csv';

export type LabelValue = 'positive' | 'negative' | 'uncertain' | 'not-mentioned';

export interface LexiconFinding {
  /** Stable id, lower-case with dashes ("pleural-effusion"). */
  id: string;
  /** Display name. */
  label: string;
  /** Terms that mean the finding; the last word also matches with "s" or "es". */
  synonyms: string[];
  /** Phrases that contain a synonym but are not the finding ("mass effect"). */
  exclusions: string[];
  domain?: 'radiology' | 'pathology';
}

export interface TriggerTerms {
  /** Before the finding; scope runs forward. */
  pre: string[];
  /** After the finding; scope runs backward. */
  post: string[];
}

export interface Lexicon {
  name: string;
  version: string;
  findings: LexiconFinding[];
  negation: TriggerTerms;
  uncertainty: TriggerTerms;
  historical: TriggerTerms;
  /** Look like triggers but are not; skipped. */
  pseudo: string[];
  /** Pseudo-negations that mean "present and unchanged" ("no change", "no increase"). */
  stable: string[];
  /** End the scope of a trigger. */
  termination: string[];
}

const f = (id: string, label: string, synonyms: string[], exclusions: string[] = [], domain: LexiconFinding['domain'] = 'radiology'): LexiconFinding => ({
  id,
  label,
  synonyms,
  exclusions,
  domain,
});

/**
 * The default lexicon: common radiology findings and a few pathology terms.
 * Small on purpose; add local phrasing with an imported lexicon.
 */
export const DEFAULT_LEXICON: Lexicon = {
  name: 'tamias-default',
  version: '1',
  findings: [
    f('pneumothorax', 'Pneumothorax', ['pneumothorax', 'pneumothoraces', 'ptx']),
    f(
      'pleural-effusion',
      'Pleural effusion',
      ['pleural effusion', 'effusion', 'pleural fluid', 'hydrothorax', 'hemothorax', 'haemothorax'],
      ['pericardial effusion', 'joint effusion', 'knee effusion', 'middle ear effusion', 'subdural effusion'],
    ),
    f('consolidation', 'Consolidation', ['consolidation', 'consolidative opacity', 'airspace consolidation', 'airspace disease']),
    f('nodule', 'Nodule', ['nodule', 'nodular opacity', 'pulmonary nodule'], ['thyroid nodule', 'nodule of the thyroid']),
    f('fracture', 'Fracture', ['fracture', 'fractured', 'fx']),
    f('hemorrhage', 'Hemorrhage', ['hemorrhage', 'haemorrhage', 'hematoma', 'haematoma', 'bleed', 'bleeding', 'ich', 'sah', 'sdh']),
    f('pulmonary-embolism', 'Pulmonary embolism', ['pulmonary embolism', 'pulmonary emboli', 'pulmonary embolus', 'pulmonary thromboembolism', 'pe']),
    f('cardiomegaly', 'Cardiomegaly', ['cardiomegaly', 'enlarged heart', 'cardiac enlargement', 'enlarged cardiac silhouette', 'enlargement of the cardiac silhouette']),
    f('edema', 'Edema', ['pulmonary edema', 'edema', 'oedema', 'interstitial edema', 'alveolar edema'], ['soft tissue edema', 'bone marrow edema']),
    f('atelectasis', 'Atelectasis', ['atelectasis', 'atelectases', 'atelectatic', 'lobar collapse']),
    f('mass', 'Mass', ['mass', 'masses'], ['mass effect']),
    f('carcinoma', 'Carcinoma or malignancy', ['carcinoma', 'adenocarcinoma', 'malignancy', 'malignant neoplasm', 'cancer'], [], 'pathology'),
    f('metastasis', 'Metastasis', ['metastasis', 'metastases', 'metastatic disease', 'metastatic carcinoma'], [], 'pathology'),
    f('dysplasia', 'Dysplasia', ['dysplasia', 'high grade dysplasia', 'low grade dysplasia'], [], 'pathology'),
    f(
      'lymphovascular-invasion',
      'Lymphovascular invasion',
      ['lymphovascular invasion', 'lymph vascular invasion', 'angiolymphatic invasion', 'lvi'],
      [],
      'pathology',
    ),
    f('necrosis', 'Necrosis', ['necrosis', 'tumor necrosis', 'tumour necrosis'], [], 'pathology'),
  ],
  negation: {
    pre: [
      'no',
      'not',
      'without',
      'absence of',
      'absent',
      'negative for',
      'free of',
      'no evidence of',
      'no evidence for',
      'without evidence of',
      'no sign of',
      'no signs of',
      'no findings of',
      'no findings to suggest',
      'rules out',
      'resolution of',
      'resolved',
      'denies',
      'neither',
      'nor',
      'fails to reveal',
    ],
    post: [
      'not seen',
      'not identified',
      'not visualized',
      'not visualised',
      'not demonstrated',
      'not detected',
      'not present',
      'not evident',
      'absent',
      'none',
      'negative',
      'resolved',
      'ruled out',
      'excluded',
    ],
  },
  uncertainty: {
    pre: [
      'possible',
      'possibly',
      'may',
      'might',
      'could',
      'questionable',
      'question of',
      'suspicious for',
      'suspicion of',
      'suspected',
      'concerning for',
      'concern for',
      'worrisome for',
      'suggestive of',
      'suggests',
      'suggesting',
      'cannot exclude',
      'can not exclude',
      'cannot rule out',
      'can not rule out',
      'rule out',
      'evaluate for',
      'likely',
      'probable',
      'probably',
      'presumed',
      'equivocal',
      'indeterminate',
      'borderline',
      'not certain whether',
    ],
    post: [
      'cannot be excluded',
      'can not be excluded',
      'cannot be ruled out',
      'can not be ruled out',
      'not ruled out',
      'not excluded',
      'not entirely excluded',
      'is suspected',
      'is questioned',
    ],
  },
  historical: {
    pre: ['history of', 'prior', 'previous', 'previously', 'old', 'remote', 'healed', 'status post', 's p'],
    post: [],
  },
  pseudo: [
    'not only',
    'gram negative',
    'not necessarily',
    'compared to',
    'compared with',
    'comparison with',
    'prior study',
    'prior studies',
    'prior exam',
    'prior examination',
    'prior radiograph',
    'prior radiographs',
    'prior film',
    'prior ct',
    'prior mri',
    'prior imaging',
    'previous study',
    'previous exam',
    'previous examination',
    'previous radiograph',
    'previous ct',
    'previous imaging',
  ],
  stable: [
    'no change',
    'no increase',
    'no significant change',
    'no interval change',
    'no significant interval change',
    'no appreciable change',
    'no substantial change',
    'without change',
    'without interval change',
    'no interval increase',
  ],
  termination: [
    'but',
    'however',
    'although',
    'though',
    'yet',
    'except',
    'aside from',
    'apart from',
    'which',
    'whereas',
    'while',
    'nevertheless',
    'otherwise',
    'there is',
    'there are',
    'there was',
    'there were',
    'there has been',
    'there have been',
    'due to',
    'secondary to',
    'cause of',
    'source of',
    'etiology of',
  ],
};

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

/** FNV-1a, 32 bits, as 8 hex digits. */
function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** "name@version#hash": changes whenever any term changes, for provenance. */
export function lexiconId(lex: Lexicon): string {
  const { name, version, ...terms } = lex;
  return `${name}@${version}#${fnv1a(JSON.stringify(terms))}`;
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

function cleanTerm(t: string): string {
  return t.trim().toLowerCase().replace(/\s+/g, ' ');
}

function union(a: readonly string[], b: readonly string[]): string[] {
  const out = [...a];
  for (const t of b) if (!out.includes(t)) out.push(t);
  return out;
}

function slug(id: string): string {
  return id.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function cloneLexicon(l: Lexicon): Lexicon {
  return structuredClone(l);
}

function addFinding(lex: Lexicon, add: { id: string; label?: string; synonyms: string[]; exclusions?: string[]; domain?: LexiconFinding['domain'] }): void {
  const id = slug(add.id);
  const cur = lex.findings.find((x) => x.id === id);
  const synonyms = add.synonyms.map(cleanTerm).filter(Boolean);
  const exclusions = (add.exclusions ?? []).map(cleanTerm).filter(Boolean);
  if (cur) {
    cur.synonyms = union(cur.synonyms, synonyms);
    cur.exclusions = union(cur.exclusions, exclusions);
    if (add.label) cur.label = add.label;
    if (add.domain) cur.domain = add.domain;
  } else {
    lex.findings.push({ id, label: add.label || add.id, synonyms, exclusions, ...(add.domain ? { domain: add.domain } : {}) });
  }
}

function stringList(v: unknown, path: string, nonEmpty = false): string[] {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || x.trim() === '') || (nonEmpty && v.length === 0)) {
    throw new Error(`${path} must be a ${nonEmpty ? 'non-empty ' : ''}list of terms.`);
  }
  return v as string[];
}

const TRIGGER_GROUPS = ['negation', 'uncertainty', 'historical'] as const;
const TERM_LISTS = ['pseudo', 'stable', 'termination'] as const;

/**
 * Read a JSON lexicon (`tamias.report-lexicon.v1`):
 * `{ name?, version?, mode?: "extend" | "replace", findings?: [{ id, label?, synonyms, exclusions?, domain? }],
 *    triggers?: { negation?: { pre?, post? }, uncertainty?: …, historical?: …, pseudo?, stable?, termination? } }`.
 * "extend" (default) adds to `base` (synonyms of an existing id are added); "replace" replaces the
 * findings, and every trigger list the file gives.
 */
export function parseLexiconJson(text: string, base: Lexicon = DEFAULT_LEXICON): Lexicon {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new Error(`The lexicon is not valid JSON: ${(e as Error).message}`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('The lexicon must be a JSON object.');
  const o = raw as Record<string, unknown>;
  if (o.schema !== undefined && o.schema !== 'tamias.report-lexicon.v1') throw new Error(`schema must be "tamias.report-lexicon.v1", got ${JSON.stringify(o.schema)}.`);
  const mode = o.mode ?? 'extend';
  if (mode !== 'extend' && mode !== 'replace') throw new Error('mode must be "extend" or "replace".');
  const lex = cloneLexicon(base);
  if (typeof o.name === 'string' && o.name.trim()) lex.name = o.name.trim();
  if (typeof o.version === 'string' && o.version.trim()) lex.version = o.version.trim();
  else if (typeof o.version === 'number') lex.version = String(o.version);

  if (o.findings !== undefined) {
    if (!Array.isArray(o.findings)) throw new Error('findings must be a list.');
    const parsed = o.findings.map((x, i) => {
      const p = `findings[${i}]`;
      if (!x || typeof x !== 'object') throw new Error(`${p} must be an object.`);
      const r = x as Record<string, unknown>;
      if (typeof r.id !== 'string' || !slug(r.id)) throw new Error(`${p}.id must be a non-empty string.`);
      const synonyms = stringList(r.synonyms, `${p}.synonyms`, true);
      const exclusions = r.exclusions === undefined ? [] : stringList(r.exclusions, `${p}.exclusions`);
      if (r.label !== undefined && typeof r.label !== 'string') throw new Error(`${p}.label must be a string.`);
      if (r.domain !== undefined && r.domain !== 'radiology' && r.domain !== 'pathology') throw new Error(`${p}.domain must be "radiology" or "pathology".`);
      return { id: r.id, synonyms, exclusions, ...(r.label ? { label: r.label as string } : {}), ...(r.domain ? { domain: r.domain as LexiconFinding['domain'] } : {}) };
    });
    if (mode === 'replace') lex.findings = [];
    for (const add of parsed) addFinding(lex, add);
  }

  if (o.triggers !== undefined) {
    if (!o.triggers || typeof o.triggers !== 'object' || Array.isArray(o.triggers)) throw new Error('triggers must be an object.');
    const t = o.triggers as Record<string, unknown>;
    for (const g of TRIGGER_GROUPS) {
      if (t[g] === undefined) continue;
      const grp = t[g] as Record<string, unknown>;
      if (!grp || typeof grp !== 'object') throw new Error(`triggers.${g} must be an object with pre and post lists.`);
      for (const side of ['pre', 'post'] as const) {
        if (grp[side] === undefined) continue;
        const terms = stringList(grp[side], `triggers.${g}.${side}`).map(cleanTerm);
        lex[g][side] = mode === 'replace' ? terms : union(lex[g][side], terms);
      }
    }
    for (const k of TERM_LISTS) {
      if (t[k] === undefined) continue;
      const terms = stringList(t[k], `triggers.${k}`).map(cleanTerm);
      lex[k] = mode === 'replace' ? terms : union(lex[k], terms);
    }
  }
  if (lex.findings.length === 0) throw new Error('The lexicon has no findings.');
  return lex;
}

const CSV_KINDS = [
  'finding',
  'exclusion',
  'negation-pre',
  'negation-post',
  'uncertainty-pre',
  'uncertainty-post',
  'historical-pre',
  'historical-post',
  'pseudo',
  'stable',
  'termination',
] as const;

/**
 * Read a CSV lexicon. Columns (header names are case-insensitive):
 *  - `finding` and `synonym` (or `term`), optional `label`: one synonym per row;
 *  - optional `kind`: finding (default), exclusion (with `finding`), negation-pre,
 *    negation-post, uncertainty-pre, uncertainty-post, historical-pre,
 *    historical-post, pseudo, stable or termination (trigger rows leave
 *    `finding` empty).
 * Adds to `base`; with `replace`, the imported findings replace the base findings.
 */
export function parseLexiconCsv(text: string, base: Lexicon = DEFAULT_LEXICON, opts: { replace?: boolean } = {}): Lexicon {
  const rows = parseCsvLines(text.replace(/^\uFEFF/, ''));
  if (rows.length === 0) throw new Error('The lexicon CSV is empty.');
  const header = rows[0]!.cells.map((c) => c.trim().toLowerCase());
  const col = (...names: string[]) => header.findIndex((h) => names.includes(h));
  const fi = col('finding', 'finding_id', 'id');
  const ti = col('synonym', 'term', 'phrase');
  const li = col('label', 'name');
  const ki = col('kind', 'type');
  if (fi < 0) throw new Error('The lexicon CSV needs a finding column.');
  if (ti < 0) throw new Error('The lexicon CSV needs a synonym (or term) column.');
  const lex = cloneLexicon(base);
  if (opts.replace) lex.findings = [];
  const cell = (r: string[], i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');
  for (const { line, cells } of rows.slice(1)) {
    const kind = (cell(cells, ki) || 'finding').toLowerCase() as (typeof CSV_KINDS)[number];
    if (!CSV_KINDS.includes(kind)) throw new Error(`line ${line}: unknown kind "${kind}" (use ${CSV_KINDS.join(', ')}).`);
    const term = cleanTerm(cell(cells, ti));
    if (!term) throw new Error(`line ${line}: the term is empty.`);
    const finding = cell(cells, fi);
    if (kind === 'finding' || kind === 'exclusion') {
      if (!slug(finding)) throw new Error(`line ${line}: a ${kind} row needs a finding id.`);
      if (kind === 'finding') {
        const label = cell(cells, li);
        addFinding(lex, { id: finding, synonyms: [term], ...(label ? { label } : {}) });
      } else {
        const cur = lex.findings.find((x) => x.id === slug(finding));
        if (!cur) throw new Error(`line ${line}: exclusion for unknown finding "${finding}"; list the finding first.`);
        cur.exclusions = union(cur.exclusions, [term]);
      }
    } else if (kind === 'pseudo' || kind === 'stable' || kind === 'termination') {
      lex[kind] = union(lex[kind], [term]);
    } else {
      const [group, side] = kind.split('-') as [(typeof TRIGGER_GROUPS)[number], 'pre' | 'post'];
      lex[group][side] = union(lex[group][side], [term]);
    }
  }
  if (lex.findings.length === 0) throw new Error('The lexicon has no findings.');
  return lex;
}

/** The lexicon as JSON, for users to start their own from the default. */
export function lexiconToJson(lex: Lexicon): string {
  return `${JSON.stringify(
    {
      schema: 'tamias.report-lexicon.v1',
      name: lex.name,
      version: lex.version,
      mode: 'replace',
      findings: lex.findings,
      triggers: {
        negation: lex.negation,
        uncertainty: lex.uncertainty,
        historical: lex.historical,
        pseudo: lex.pseudo,
        stable: lex.stable,
        termination: lex.termination,
      },
    },
    null,
    2,
  )}\n`;
}
