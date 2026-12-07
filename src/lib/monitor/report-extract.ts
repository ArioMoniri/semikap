/**
 * Rule-based labels from free-text radiology and pathology reports, after
 * NegEx (Chapman et al. 2001) and pyConText (Harkema et al. 2009), with the
 * CheXpert outcomes (Irvin et al. 2019): positive, negative, uncertain or not
 * mentioned. Runs on this device; no model, no network.
 *
 * 1. Sections. Headers such as "FINDINGS:" and "IMPRESSION:" are found at the
 *    start of a line (any case) or anywhere in upper case. Indication, history,
 *    comparison and technique sections are ignored ("rule out pneumothorax" in
 *    the indication is a question, not a finding).
 * 2. Sentences: split at . ! ? before a space, and at line breaks.
 * 3. Triggers are matched first, longest phrase first; pseudo-triggers ("not
 *    only", "no change") consume their words so the "no" inside them is not a
 *    negation. A post-trigger takes a preceding auxiliary with it ("is" in "is
 *    not seen").
 * 4. Findings are matched on word boundaries (the last word also with "s" or
 *    "es"), unless an exclusion phrase of that finding covers them.
 * 5. Scope. A negation or uncertainty trigger before a finding applies when
 *    nothing ends its scope in between: a termination term ("but", "however"),
 *    a semicolon, the end of the sentence, or another negation,
 *    uncertainty or pseudo-trigger (pyConText: a modifier of another kind ends
 *    the scope). A trigger after the finding applies backwards on the same
 *    terms. Historical triggers have their own scope and only stop at
 *    termination terms and punctuation, so "no evidence of prior fracture"
 *    stays negated.
 * 6. A mention is uncertain if an uncertainty trigger applies, else negative if
 *    a negation applies, else (if historical) `historicalAs` (uncertain by
 *    default), else positive. A `stable` pseudo-trigger ("no increase in")
 *    marks a positive mention as unchanged.
 * 7. Per finding, the IMPRESSION decides when it mentions the finding, then
 *    FINDINGS, then text outside any section. Within that section current
 *    mentions win over historical ones, and positive > uncertain > negative
 *    (the CheXpert aggregation).
 */

import { DEFAULT_LEXICON, type LabelValue, type Lexicon } from './report-lexicon';

/** Version of the rules; the lexicon id is recorded next to it. */
export const EXTRACTOR_VERSION = 'tamias-report-rules/1';

export type SectionKind = 'impression' | 'findings' | 'other' | 'ignored';

export interface Section {
  kind: SectionKind;
  /** The header as written, without the colon; empty for text before any header. */
  name: string;
  /** Text range of the section body. */
  start: number;
  end: number;
}

export type TriggerKind = 'negation' | 'uncertainty' | 'historical';

export interface Mention {
  findingId: string;
  /** Matched words in the report: text.slice(start, end). */
  text: string;
  start: number;
  end: number;
  section: SectionKind;
  sectionName: string;
  sentenceStart: number;
  sentenceEnd: number;
  label: Exclude<LabelValue, 'not-mentioned'>;
  /** The trigger that decided the label (none for a plain positive mention). */
  trigger?: { kind: TriggerKind; text: string; start: number; end: number; position: 'pre' | 'post' };
  historical: boolean;
  /** "No change in …", "no increase in …": present and unchanged. */
  stable: boolean;
}

export interface FindingLabel {
  findingId: string;
  label: LabelValue;
  /** The mention that decided the label; null when not mentioned. */
  evidence: Mention | null;
  /** Every mention outside ignored sections. */
  mentions: Mention[];
}

export interface ExtractOptions {
  /** Label for findings that are only mentioned as history ("prior fracture"). Default uncertain. */
  historicalAs?: Exclude<LabelValue, 'not-mentioned'>;
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

const HEADERS: Record<Exclude<SectionKind, 'other'>, string[]> = {
  impression: ['impression', 'impressions', 'conclusion', 'conclusions', 'summary', 'opinion', 'assessment', 'final diagnosis', 'diagnosis', 'interpretation'],
  findings: [
    'findings',
    'finding',
    'report',
    'result',
    'results',
    'description',
    'microscopic description',
    'microscopic',
    'gross description',
    'gross',
    'comment',
    'comments',
    'discussion',
    'addendum',
  ],
  ignored: [
    'indication',
    'indications',
    'clinical indication',
    'clinical history',
    'history',
    'clinical information',
    'clinical details',
    'clinical question',
    'reason for exam',
    'reason for examination',
    'reason for study',
    'reason for referral',
    'comparison',
    'comparisons',
    'technique',
    'procedure',
    'examination',
    'exam',
    'study',
    'protocol',
    'contrast',
    'dose',
    'specimen',
  ],
};

const HEADER_KIND = new Map<string, SectionKind>();
for (const [kind, names] of Object.entries(HEADERS) as [SectionKind, string[]][]) for (const n of names) HEADER_KIND.set(n, kind);
const HEADER_ALT = [...HEADER_KIND.keys()].sort((a, b) => b.length - a.length).map((n) => n.replace(/ /g, '[ \\t]+')).join('|');
/** A header at the start of a line, in any case. */
const LINE_HEADER = new RegExp(`(^|\\n)[ \\t]*(${HEADER_ALT})[ \\t]*:`, 'gi');
/** A header anywhere, written in upper case ("… normal. IMPRESSION: …"). */
const INLINE_HEADER = new RegExp(`(?<![A-Za-z])(${HEADER_ALT.toUpperCase().replace(/\[ \\T\]/g, '[ \\t]')})[ \\t]*:`, 'g');

/** Split a report into sections; text before the first header is an "other" section. */
export function detectSections(text: string): Section[] {
  const hits = new Map<number, { name: string; bodyStart: number }>();
  for (const m of text.matchAll(LINE_HEADER)) {
    const nameStart = m.index! + m[0]!.indexOf(m[2]!, m[1]!.length);
    hits.set(nameStart, { name: m[2]!, bodyStart: m.index! + m[0]!.length });
  }
  for (const m of text.matchAll(INLINE_HEADER)) {
    if (!hits.has(m.index!)) hits.set(m.index!, { name: m[1]!, bodyStart: m.index! + m[0]!.length });
  }
  const starts = [...hits.keys()].sort((a, b) => a - b);
  const out: Section[] = [];
  const lead = starts.length ? starts[0]! : text.length;
  if (text.slice(0, lead).trim()) out.push({ kind: 'other', name: '', start: 0, end: lead });
  starts.forEach((s, i) => {
    const h = hits.get(s)!;
    const end = i + 1 < starts.length ? starts[i + 1]! : text.length;
    const key = h.name.toLowerCase().replace(/\s+/g, ' ');
    out.push({ kind: HEADER_KIND.get(key) ?? 'other', name: h.name.replace(/\s+/g, ' '), start: h.bodyStart, end });
  });
  return out;
}

// ---------------------------------------------------------------------------
// Tokens and phrases
// ---------------------------------------------------------------------------

interface Tok {
  w: string;
  start: number;
  end: number;
  /** Ends a scope: a semicolon. (A colon does not: "Pneumothorax: none".) */
  stop: boolean;
  punct: boolean;
}

/** Lower-case per UTF-16 unit, so offsets into the original text stay valid. */
function lowerSameLength(s: string): string {
  let out = '';
  for (const ch of s) {
    const l = ch.toLowerCase();
    out += l.length === ch.length ? l : ch;
  }
  return out;
}

function tokenize(lower: string, from: number, to: number): Tok[] {
  const re = /[a-z0-9]+|[,;:()]/g;
  re.lastIndex = from;
  const out: Tok[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(lower)) && m.index < to) {
    if (m.index + m[0].length > to) break;
    const punct = !/[a-z0-9]/.test(m[0]);
    out.push({ w: m[0], start: m.index, end: m.index + m[0].length, stop: m[0] === ';', punct });
  }
  return out;
}

function words(phrase: string): string[] {
  return phrase.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

type TriggerCategory = 'pseudo' | 'stable' | 'uncertainty' | 'negation' | 'historical' | 'termination';
/** Priority when the same phrase is listed in several categories. */
const CATEGORY_RANK: Record<TriggerCategory, number> = { pseudo: 0, stable: 1, uncertainty: 2, negation: 3, historical: 4, termination: 5 };

interface TriggerEntry {
  words: string[];
  category: TriggerCategory;
  pre: boolean;
  post: boolean;
}

interface CompiledLexicon {
  triggers: Map<string, TriggerEntry[]>;
  findings: { id: string; synonyms: string[][]; exclusions: string[][] }[];
}

const compiledCache = new WeakMap<Lexicon, CompiledLexicon>();

function compile(lex: Lexicon): CompiledLexicon {
  const hit = compiledCache.get(lex);
  if (hit) return hit;
  const byKey = new Map<string, TriggerEntry>();
  const add = (phrase: string, category: TriggerCategory, side: 'pre' | 'post' | 'both') => {
    const w = words(phrase);
    if (w.length === 0) return;
    const key = w.join(' ');
    const cur = byKey.get(key);
    if (cur && CATEGORY_RANK[cur.category] < CATEGORY_RANK[category]) return;
    if (cur && cur.category === category) {
      cur.pre ||= side !== 'post';
      cur.post ||= side !== 'pre';
      return;
    }
    byKey.set(key, { words: w, category, pre: side !== 'post', post: side !== 'pre' });
  };
  for (const t of lex.pseudo) add(t, 'pseudo', 'both');
  for (const t of lex.stable) add(t, 'stable', 'pre');
  for (const g of ['uncertainty', 'negation', 'historical'] as const) {
    for (const t of lex[g].pre) add(t, g, 'pre');
    for (const t of lex[g].post) add(t, g, 'post');
  }
  for (const t of lex.termination) add(t, 'termination', 'both');
  const triggers = new Map<string, TriggerEntry[]>();
  for (const e of byKey.values()) {
    const list = triggers.get(e.words[0]!) ?? [];
    list.push(e);
    triggers.set(e.words[0]!, list);
  }
  for (const list of triggers.values()) list.sort((a, b) => b.words.length - a.words.length);
  const c: CompiledLexicon = {
    triggers,
    findings: lex.findings.map((x) => ({
      id: x.id,
      synonyms: x.synonyms.map(words).filter((w) => w.length > 0).sort((a, b) => b.length - a.length),
      exclusions: x.exclusions.map(words).filter((w) => w.length > 0),
    })),
  };
  compiledCache.set(lex, c);
  return c;
}

/** Length of `phrase` matched at token i (words only), or 0. `plural` lets the last word take s/es. */
function matchAt(toks: Tok[], i: number, phrase: string[], plural: boolean): number {
  if (i + phrase.length > toks.length) return 0;
  for (let k = 0; k < phrase.length; k++) {
    const t = toks[i + k]!;
    if (t.punct) return 0;
    const p = phrase[k]!;
    const last = k === phrase.length - 1;
    if (t.w !== p && !(plural && last && (t.w === `${p}s` || t.w === `${p}es`))) return 0;
  }
  return phrase.length;
}

const AUXILIARIES = new Set(['is', 'are', 'was', 'were', 'be', 'been', 'has', 'have', 'had']);

interface FoundTrigger {
  category: TriggerCategory;
  pre: boolean;
  post: boolean;
  /** Token range [a, b). */
  a: number;
  b: number;
}

// ---------------------------------------------------------------------------
// Sentences
// ---------------------------------------------------------------------------

function sentences(text: string, from: number, to: number): [number, number][] {
  const out: [number, number][] = [];
  let s = from;
  for (let i = from; i < to; i++) {
    const ch = text[i]!;
    const endHere = ch === '\n' || ((ch === '.' || ch === '!' || ch === '?') && (i + 1 >= to || /\s/.test(text[i + 1]!)));
    if (endHere) {
      if (text.slice(s, i + 1).trim()) out.push([s, i + 1]);
      s = i + 1;
    }
  }
  if (s < to && text.slice(s, to).trim()) out.push([s, to]);
  return out;
}

// ---------------------------------------------------------------------------
// Mentions
// ---------------------------------------------------------------------------

const CERTAINTY = new Set<TriggerCategory>(['negation', 'uncertainty', 'pseudo', 'stable']);

function sentenceMentions(
  text: string,
  lower: string,
  range: [number, number],
  section: Section,
  lex: CompiledLexicon,
  historicalAs: Exclude<LabelValue, 'not-mentioned'>,
): Mention[] {
  const toks = tokenize(lower, range[0], range[1]);
  // Triggers, longest first, left to right.
  const found: FoundTrigger[] = [];
  const inTrigger = new Uint8Array(toks.length);
  for (let i = 0; i < toks.length; ) {
    const t = toks[i]!;
    const cands = t.punct ? undefined : lex.triggers.get(t.w);
    let best: TriggerEntry | null = null;
    let len = 0;
    for (const c of cands ?? []) {
      const l = matchAt(toks, i, c.words, false);
      if (l > len || (l === len && l > 0 && best && CATEGORY_RANK[c.category] < CATEGORY_RANK[best.category])) {
        best = c;
        len = l;
      }
    }
    if (best && len > 0) {
      let a = i;
      if (best.post) while (a > 0 && !inTrigger[a - 1] && AUXILIARIES.has(toks[a - 1]!.w)) a--;
      found.push({ category: best.category, pre: best.pre, post: best.post, a, b: i + len });
      for (let k = a; k < i + len; k++) inTrigger[k] = 1;
      i += len;
    } else {
      i++;
    }
  }
  const triggerAt = new Map<number, FoundTrigger>();
  for (const f of found) for (let k = f.a; k < f.b; k++) triggerAt.set(k, f);

  const out: Mention[] = [];
  for (const fd of lex.findings) {
    const blocked = new Uint8Array(toks.length);
    for (const ex of fd.exclusions) {
      for (let i = 0; i < toks.length; i++) {
        const l = matchAt(toks, i, ex, true);
        for (let k = i; k < i + l; k++) blocked[k] = 1;
      }
    }
    for (let i = 0; i < toks.length; ) {
      if (inTrigger[i] || blocked[i]) {
        i++;
        continue;
      }
      let len = 0;
      for (const syn of fd.synonyms) {
        const l = matchAt(toks, i, syn, true);
        if (l > len) {
          let clear = true;
          for (let k = i; k < i + l; k++) if (inTrigger[k] || blocked[k]) clear = false;
          if (clear) len = l;
        }
      }
      if (len === 0) {
        i++;
        continue;
      }
      out.push(resolveMention(text, toks, i, i + len, triggerAt, fd.id, section, range, historicalAs));
      i += len;
    }
  }
  return out;
}

function isTermination(t: FoundTrigger | undefined): boolean {
  return t?.category === 'termination';
}

function resolveMention(
  text: string,
  toks: Tok[],
  a: number,
  b: number,
  triggerAt: Map<number, FoundTrigger>,
  findingId: string,
  section: Section,
  range: [number, number],
  historicalAs: Exclude<LabelValue, 'not-mentioned'>,
): Mention {
  // Nearest certainty trigger before the mention, scope unbroken.
  let preCertainty: FoundTrigger | null = null;
  let preHistorical: FoundTrigger | null = null;
  let certaintyOpen = true;
  for (let k = a - 1; k >= 0; k--) {
    const tok = toks[k]!;
    const trig = triggerAt.get(k);
    if (tok.stop || isTermination(trig)) break;
    if (!trig) continue;
    if (k !== trig.a) continue; // visit each trigger once, at its first token
    if (certaintyOpen && CERTAINTY.has(trig.category)) {
      if (trig.pre) preCertainty = trig;
      certaintyOpen = false;
    }
    if (!preHistorical && trig.category === 'historical' && trig.pre) preHistorical = trig;
  }
  // Nearest certainty trigger after the mention.
  let postCertainty: FoundTrigger | null = null;
  let postHistorical: FoundTrigger | null = null;
  certaintyOpen = true;
  for (let k = b; k < toks.length; k++) {
    const tok = toks[k]!;
    const trig = triggerAt.get(k);
    if (tok.stop || isTermination(trig)) break;
    if (!trig) continue;
    if (k !== trig.a) continue;
    if (certaintyOpen && CERTAINTY.has(trig.category)) {
      if (trig.post) postCertainty = trig;
      certaintyOpen = false;
    }
    if (!postHistorical && trig.category === 'historical' && trig.post) postHistorical = trig;
  }
  const applied = [preCertainty, postCertainty].filter((x): x is FoundTrigger => x !== null);
  const uncertain = applied.find((x) => x.category === 'uncertainty');
  const negated = applied.find((x) => x.category === 'negation');
  const stable = applied.some((x) => x.category === 'stable');
  const hist = preHistorical ?? postHistorical;

  let label: Mention['label'];
  let decider: FoundTrigger | undefined;
  if (uncertain) {
    label = 'uncertain';
    decider = uncertain;
  } else if (negated) {
    label = 'negative';
    decider = negated;
  } else if (hist) {
    label = historicalAs;
    decider = hist;
  } else {
    label = 'positive';
  }
  const start = toks[a]!.start;
  const end = toks[b - 1]!.end;
  const m: Mention = {
    findingId,
    text: text.slice(start, end),
    start,
    end,
    section: section.kind,
    sectionName: section.name,
    sentenceStart: range[0] + (text.slice(range[0], range[1]).length - text.slice(range[0], range[1]).trimStart().length),
    sentenceEnd: range[1],
    label,
    historical: !!hist,
    stable: stable && label === 'positive',
  };
  if (decider) {
    const ts = toks[decider.a]!.start;
    const te = toks[decider.b - 1]!.end;
    m.trigger = {
      kind: decider.category as TriggerKind,
      text: text.slice(ts, te),
      start: ts,
      end: te,
      position: decider === preCertainty || decider === preHistorical ? 'pre' : 'post',
    };
  }
  return m;
}

// ---------------------------------------------------------------------------
// Report → labels
// ---------------------------------------------------------------------------

const SECTION_RANK: Record<SectionKind, number> = { impression: 0, findings: 1, other: 2, ignored: 3 };
const LABEL_RANK: Record<Mention['label'], number> = { positive: 0, uncertain: 1, negative: 2 };

function decide(mentions: Mention[]): Mention | null {
  if (mentions.length === 0) return null;
  const best = Math.min(...mentions.map((m) => SECTION_RANK[m.section]));
  const inSection = mentions.filter((m) => SECTION_RANK[m.section] === best);
  const current = inSection.filter((m) => !m.historical);
  const pool = current.length > 0 ? current : inSection;
  return [...pool].sort((x, y) => LABEL_RANK[x.label] - LABEL_RANK[y.label] || x.start - y.start)[0]!;
}

/** Label every finding of the lexicon in one report. */
export function extractLabels(
  text: string,
  lexicon: Lexicon = DEFAULT_LEXICON,
  opts: ExtractOptions = {},
): { sections: Section[]; findings: FindingLabel[] } {
  const lex = compile(lexicon);
  const lower = lowerSameLength(text);
  const historicalAs = opts.historicalAs ?? 'uncertain';
  const detected = detectSections(text);
  const sections = detected.length > 0 ? detected : [{ kind: 'other' as const, name: '', start: 0, end: text.length }];
  const all: Mention[] = [];
  for (const s of sections) {
    if (s.kind === 'ignored') continue;
    for (const range of sentences(text, s.start, s.end)) all.push(...sentenceMentions(text, lower, range, s, lex, historicalAs));
  }
  const findings = lexicon.findings.map((fd): FindingLabel => {
    const mentions = all.filter((m) => m.findingId === fd.id).sort((x, y) => x.start - y.start);
    const evidence = decide(mentions);
    return { findingId: fd.id, label: evidence ? evidence.label : 'not-mentioned', evidence, mentions };
  });
  return { sections, findings };
}

/** The label of one finding in one report. */
export function labelFor(text: string, findingId: string, lexicon: Lexicon = DEFAULT_LEXICON, opts: ExtractOptions = {}): FindingLabel {
  if (!lexicon.findings.some((x) => x.id === findingId)) throw new Error(`The lexicon has no finding "${findingId}".`);
  return extractLabels(text, lexicon, opts).findings.find((x) => x.findingId === findingId)!;
}
