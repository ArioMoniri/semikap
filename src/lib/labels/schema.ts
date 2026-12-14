/**
 * Label schema `tamias.labelschema.v1`: one definition of what is labelled,
 * used by the viewer's segments, the DICOM-SEG export and the benchmark's
 * label alignment.
 *
 * Each label has a stable value (never reused, even once retired), a name,
 * a colour, a reader guideline, synonyms that model outputs and reference
 * files may use for it, and optional coded concepts for DICOM-SEG
 * (Segmented Property Category and Type, CID 7150 and 7151 of PS3.16, plus a
 * type modifier and an anatomic region). A code the schema author is not
 * sure of is marked `check: true`; the editor lists those for review.
 *
 * The parser is strict, like `src/lib/inference/manifest.ts`. Pure.
 */

export const LABEL_SCHEMA_ID = 'tamias.labelschema.v1';

/** A coded concept: coding scheme designator (SCT, DCM, NCIt), code value and code meaning. */
export interface CodedConcept {
  scheme: string;
  value: string;
  meaning: string;
  /** The author is not sure of this code; someone should check it before relying on it. */
  check?: boolean;
  /** Why the code needs checking, or where it came from. */
  note?: string;
}

export interface SchemaLabel {
  /** Label value in masks, 1-255. Never reused once given, even after the label is retired. */
  value: number;
  name: string;
  /** Display colour, #rrggbb. */
  color: string;
  /** Guideline for readers: what to include and exclude. */
  description?: string;
  /** Other names model outputs or reference files use for this label. */
  synonyms?: string[];
  /** Segmented Property Category (CID 7150). */
  category?: CodedConcept;
  /** Segmented Property Type (CID 7151). */
  type?: CodedConcept;
  /** Segmented Property Type Modifier, such as laterality (CID 244). */
  typeModifier?: CodedConcept;
  /** Anatomic Region the label lies in. */
  anatomicRegion?: CodedConcept;
  /** No longer used for new work; the value stays reserved. */
  retired?: boolean;
}

export interface LabelSchema {
  schema: typeof LABEL_SCHEMA_ID;
  name: string;
  /** The schema author's own version string. */
  version?: string;
  description?: string;
  labels: SchemaLabel[];
}

export class LabelSchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LabelSchemaError';
  }
}

const CODE_KEYS = ['category', 'type', 'typeModifier', 'anatomicRegion'] as const;
const LABEL_KEYS = new Set(['value', 'name', 'color', 'description', 'synonyms', 'retired', ...CODE_KEYS]);
const SCHEMA_KEYS = new Set(['schema', 'name', 'version', 'description', 'labels']);
const HEX = /^#[0-9a-f]{6}$/i;

/** Lower case, accents removed, runs of spaces, underscores, dashes and dots as one space. */
export function normalizeLabelName(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[\s_.-]+/g, ' ')
    .trim();
}

function fail(path: string, msg: string): never {
  throw new LabelSchemaError(`${path}: ${msg}`);
}

function optString(o: Record<string, unknown>, key: string, path: string): string | undefined {
  const v = o[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'string') fail(`${path}.${key}`, 'must be text');
  return v;
}

function parseCode(raw: unknown, path: string): CodedConcept {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) fail(path, 'must be an object with scheme, value and meaning');
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!['scheme', 'value', 'meaning', 'check', 'note'].includes(k)) fail(path, `unknown field "${k}"`);
  const need = (k: string) => {
    const v = o[k];
    if (typeof v !== 'string' || !v.trim()) fail(`${path}.${k}`, 'must be non-empty text');
    return v.trim();
  };
  const code: CodedConcept = { scheme: need('scheme'), value: need('value'), meaning: need('meaning') };
  // DICOM SH (code value, scheme designator) and LO (meaning) limits.
  if (code.scheme.length > 16) fail(`${path}.scheme`, 'is longer than 16 characters');
  if (code.value.length > 64) fail(`${path}.value`, 'is longer than 64 characters');
  if (code.meaning.length > 64) fail(`${path}.meaning`, 'is longer than 64 characters');
  if (o.check !== undefined) {
    if (typeof o.check !== 'boolean') fail(`${path}.check`, 'must be true or false');
    if (o.check) code.check = true;
  }
  const note = optString(o, 'note', path);
  if (note?.trim()) code.note = note.trim();
  return code;
}

function parseLabel(raw: unknown, path: string): SchemaLabel {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) fail(path, 'must be an object');
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!LABEL_KEYS.has(k)) fail(path, `unknown field "${k}"`);
  const value = o.value;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 255) {
    fail(`${path}.value`, 'must be a whole number from 1 to 255 (0 is background)');
  }
  const name = o.name;
  if (typeof name !== 'string' || !name.trim()) fail(`${path}.name`, 'must be non-empty text');
  if (name.trim().length > 64) fail(`${path}.name`, 'is longer than 64 characters');
  const color = o.color;
  if (typeof color !== 'string' || !HEX.test(color)) fail(`${path}.color`, 'must be a colour like #1f77b4');
  const label: SchemaLabel = { value, name: name.trim(), color: color.toLowerCase() };
  const description = optString(o, 'description', path);
  if (description?.trim()) label.description = description.trim();
  if (o.synonyms !== undefined) {
    if (!Array.isArray(o.synonyms) || o.synonyms.some((x) => typeof x !== 'string')) fail(`${path}.synonyms`, 'must be a list of text');
    const syn = [...new Set((o.synonyms as string[]).map((x) => x.trim()).filter(Boolean))];
    if (syn.length) label.synonyms = syn;
  }
  for (const k of CODE_KEYS) if (o[k] !== undefined) label[k] = parseCode(o[k], `${path}.${k}`);
  if (o.retired !== undefined) {
    if (typeof o.retired !== 'boolean') fail(`${path}.retired`, 'must be true or false');
    if (o.retired) label.retired = true;
  }
  return label;
}

/**
 * Check that no value is used twice (retired labels included) and that no
 * name or synonym points at two active labels.
 */
function checkUnique(labels: readonly SchemaLabel[]): void {
  const values = new Map<number, string>();
  const names = new Map<string, string>();
  for (const l of labels) {
    const prev = values.get(l.value);
    if (prev !== undefined) fail('labels', `value ${l.value} is used by both "${prev}" and "${l.name}"; values are never reused`);
    values.set(l.value, l.name);
    if (l.retired) continue;
    for (const n of [l.name, ...(l.synonyms ?? [])]) {
      const key = normalizeLabelName(n);
      const owner = names.get(key);
      if (owner !== undefined && owner !== l.name) fail('labels', `"${n}" names both "${owner}" and "${l.name}"`);
      names.set(key, l.name);
    }
  }
}

/** Parse and validate a `tamias.labelschema.v1` document (already JSON-parsed). */
export function parseLabelSchema(raw: unknown): LabelSchema {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new LabelSchemaError('A label schema must be a JSON object.');
  const o = raw as Record<string, unknown>;
  if (o.schema !== LABEL_SCHEMA_ID) throw new LabelSchemaError(`"schema" must be "${LABEL_SCHEMA_ID}".`);
  for (const k of Object.keys(o)) if (!SCHEMA_KEYS.has(k)) fail('schema', `unknown field "${k}"`);
  const name = o.name;
  if (typeof name !== 'string' || !name.trim()) fail('name', 'must be non-empty text');
  if (!Array.isArray(o.labels)) fail('labels', 'must be a list');
  const labels = (o.labels as unknown[]).map((l, i) => parseLabel(l, `labels[${i}]`));
  checkUnique(labels);
  const version = optString(o, 'version', 'schema')?.trim();
  const description = optString(o, 'description', 'schema')?.trim();
  return {
    schema: LABEL_SCHEMA_ID,
    name: name.trim(),
    ...(version ? { version } : {}),
    ...(description ? { description } : {}),
    labels: labels.sort((a, b) => a.value - b.value),
  };
}

/** Parse schema JSON text. */
export function parseLabelSchemaJson(text: string): LabelSchema {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new LabelSchemaError(`Not valid JSON (${(e as Error).message}).`);
  }
  return parseLabelSchema(raw);
}

/** The schema as indented JSON text, ready to save. */
export function labelSchemaToJson(schema: LabelSchema): string {
  return `${JSON.stringify(parseLabelSchema(schema), null, 2)}\n`;
}

export const activeLabels = (schema: LabelSchema): SchemaLabel[] => schema.labels.filter((l) => !l.retired);

/** The value the next new label gets: one above every value ever used. */
export function nextLabelValue(schema: LabelSchema): number {
  return schema.labels.reduce((m, l) => Math.max(m, l.value), 0) + 1;
}

/** Okabe-Ito colours (colour-blind safe), cycled for labels added in the editor. */
const NEW_LABEL_COLORS = ['#0072b2', '#d55e00', '#009e73', '#cc79a7', '#e69f00', '#56b4e9', '#f0e442'] as const;

/** A colour for the next label added to the schema. */
export function nextLabelColor(schema: LabelSchema): string {
  return NEW_LABEL_COLORS[schema.labels.length % NEW_LABEL_COLORS.length]!;
}

/** A copy of the schema with a new label at {@link nextLabelValue}. */
export function addLabel(schema: LabelSchema, label: Omit<SchemaLabel, 'value'>): LabelSchema {
  const value = nextLabelValue(schema);
  if (value > 255) throw new LabelSchemaError('All label values from 1 to 255 have been used.');
  return parseLabelSchema({ ...schema, labels: [...schema.labels, { ...label, value }] });
}

/** A copy of the schema with one label's fields changed (its value cannot change). */
export function updateLabel(schema: LabelSchema, value: number, patch: Partial<Omit<SchemaLabel, 'value'>>): LabelSchema {
  return parseLabelSchema({
    ...schema,
    labels: schema.labels.map((l) => (l.value === value ? { ...l, ...patch, value } : l)),
  });
}

/** Retire a label: it stops matching, and its value is never given to another label. */
export function retireLabel(schema: LabelSchema, value: number): LabelSchema {
  return updateLabel(schema, value, { retired: true });
}

/** Every code marked `check`, with the label and field it sits on. */
export function codesToCheck(schema: LabelSchema): Array<{ label: SchemaLabel; field: (typeof CODE_KEYS)[number]; code: CodedConcept }> {
  const out: Array<{ label: SchemaLabel; field: (typeof CODE_KEYS)[number]; code: CodedConcept }> = [];
  for (const label of activeLabels(schema)) {
    for (const field of CODE_KEYS) {
      const code = label[field];
      if (code?.check) out.push({ label, field, code });
    }
  }
  return out;
}

/* -------------------------------- Matching ------------------------------- */

/** By the label's name, by a synonym, or (for a file that names no labels) by the schema's value. */
export type MatchHow = 'name' | 'synonym' | 'value';

/** The active label a name refers to, by its name first and then its synonyms. */
export function findLabel(schema: LabelSchema, name: string): { label: SchemaLabel; how: MatchHow } | null {
  const key = normalizeLabelName(name);
  if (!key) return null;
  const active = activeLabels(schema);
  const byName = active.find((l) => normalizeLabelName(l.name) === key);
  if (byName) return { label: byName, how: 'name' };
  const bySyn = active.find((l) => (l.synonyms ?? []).some((s) => normalizeLabelName(s) === key));
  return bySyn ? { label: bySyn, how: 'synonym' } : null;
}

export interface LabelMatch {
  /** Value in the source mask. */
  from: number;
  /** Name the source gave it ("Label n" when it had none). */
  sourceName: string;
  /** Value it has after alignment. */
  to: number;
  /** Name after alignment: the schema's name, or the source name when nothing matched. */
  name: string;
  /** How it matched, or null when the schema has no such label. */
  how: MatchHow | null;
}

/**
 * Maps the label values of several masks (a prediction and a reference, or
 * many readers) onto one schema. Labels are matched by name, then synonym;
 * an unnamed label keeps its value when the schema has a label there.
 * Matched labels take the schema value;
 * unmatched labels take values above every schema value, the same value for
 * the same name in every mask, so they still pair up and never collide with a
 * schema label.
 */
export class SchemaAligner {
  private fresh = new Map<string, number>();
  private next: number;

  constructor(readonly schema: LabelSchema) {
    this.next = nextLabelValue(schema);
  }

  private freshValue(name: string): number {
    const key = normalizeLabelName(name);
    let v = this.fresh.get(key);
    if (v === undefined) {
      if (this.next > 255) throw new LabelSchemaError('Too many labels the schema does not know to fit in an 8-bit mask.');
      v = this.next++;
      this.fresh.set(key, v);
    }
    return v;
  }

  /** How each value in `values` maps, given the source's names for them. */
  match(values: Iterable<number>, names: Readonly<Record<number, string>> = {}): LabelMatch[] {
    const out: LabelMatch[] = [];
    for (const from of [...new Set(values)].filter((v) => v !== 0).sort((a, b) => a - b)) {
      const given = names[from]?.trim();
      const sourceName = given || `Label ${from}`;
      // A file that names no labels is taken to use the schema's values.
      const byValue = given ? undefined : activeLabels(this.schema).find((l) => l.value === from);
      const hit = given ? findLabel(this.schema, given) : byValue ? { label: byValue, how: 'value' as const } : null;
      if (hit) out.push({ from, sourceName, to: hit.label.value, name: hit.label.name, how: hit.how });
      else out.push({ from, sourceName, to: this.freshValue(sourceName), name: sourceName, how: null });
    }
    return out;
  }

  /** A mask with its values mapped onto the schema, the names that go with it, and the matches. */
  align(mask: ArrayLike<number>, names: Readonly<Record<number, string>> = {}): { mask: Uint8Array<ArrayBuffer>; names: Record<number, string>; matches: LabelMatch[] } {
    const present = new Set<number>();
    for (let i = 0; i < mask.length; i++) if (mask[i] !== 0) present.add(mask[i]!);
    const matches = this.match(present, names);
    const lut = new Map(matches.map((m) => [m.from, m.to]));
    const out = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i++) {
      const v = mask[i]!;
      if (v !== 0) out[i] = lut.get(v)!;
    }
    const outNames: Record<number, string> = {};
    for (const m of matches) outNames[m.to] = m.name;
    return { mask: out, names: outNames, matches };
  }
}

/** One plain sentence on how a source's labels matched the schema. */
export function describeMatches(matches: readonly LabelMatch[], schemaName: string): string {
  if (matches.length === 0) return `No labels to match to "${schemaName}".`;
  const missed = matches.filter((m) => m.how === null);
  const viaSyn = matches.filter((m) => m.how === 'synonym');
  const viaValue = matches.filter((m) => m.how === 'value');
  const parts = [`${matches.length - missed.length} of ${matches.length} labels matched "${schemaName}"`];
  if (viaSyn.length) parts.push(`${viaSyn.map((m) => `${m.sourceName} as ${m.name}`).join(', ')} by synonym`);
  if (viaValue.length) parts.push(`${viaValue.map((m) => m.name).join(', ')} by value, as the file names no labels`);
  let s = parts.join('; ');
  if (missed.length) s += `. Not in the schema: ${missed.map((m) => m.sourceName).join(', ')}. Add them, or a synonym, to match them`;
  return `${s}.`;
}

/**
 * A model's labels for the viewer under a schema: the mask with schema
 * values, and one segment per label with the schema's name and colour (a
 * label the schema does not know keeps its own name and `colors` entry).
 */
export function schemaSegments(
  mask: ArrayLike<number>,
  names: Readonly<Record<number, string>>,
  schema: LabelSchema,
  colors: Readonly<Record<number, string>> = {}
): { labels: Uint8Array<ArrayBuffer>; segments: Array<{ index: number; label: string; color?: string }>; matches: LabelMatch[] } {
  const { mask: labels, matches } = new SchemaAligner(schema).align(mask, names);
  const byValue = new Map(schema.labels.map((l) => [l.value, l]));
  const seen = new Set<number>();
  const segments: Array<{ index: number; label: string; color?: string }> = [];
  for (const m of matches) {
    if (seen.has(m.to)) continue;
    seen.add(m.to);
    const color = m.how ? byValue.get(m.to)?.color : colors[m.from];
    segments.push({ index: m.to, label: m.name, ...(color ? { color } : {}) });
  }
  return { labels, segments: segments.sort((a, b) => a.index - b.index), matches };
}
