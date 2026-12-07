/**
 * Text metrics for vision-language model answers. All are offline and deterministic.
 *
 *  norm(s)  lowercase → punctuation to spaces → drop articles (a, an, the) → collapse spaces
 *  EM       [norm(â) = norm(a)]
 *  F1       2PR / (P + R) over the token multisets of norm(â) and norm(a)
 *  recall   |tok(â) ∩ tok(a)| / |tok(a)|   (used for VQA-RAD / SLAKE open questions)
 *  BLEU-n   BP · exp((1/n) Σ_{k≤n} log p_k), p_k clipped k-gram precision,
 *           BP = min(1, e^{1 − r/c}); sentence level, single reference, no smoothing
 *  ROUGE-L  F = (1 + β²) P R / (R + β² P), P = LCS/|c|, R = LCS/|r|, β = 1
 */

const ARTICLES = new Set(['a', 'an', 'the']);

function basicTokens(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 0);
}

export function normalizeAnswer(s: string): string {
  return basicTokens(s)
    .filter((t) => !ARTICLES.has(t))
    .join(' ');
}

function answerTokens(s: string): string[] {
  const n = normalizeAnswer(s);
  return n.length === 0 ? [] : n.split(' ');
}

export function exactMatch(prediction: string, answer: string): number {
  return normalizeAnswer(prediction) === normalizeAnswer(answer) ? 1 : 0;
}

function overlap(a: string[], b: string[]): number {
  const counts = new Map<string, number>();
  for (const t of b) counts.set(t, (counts.get(t) ?? 0) + 1);
  let common = 0;
  for (const t of a) {
    const c = counts.get(t) ?? 0;
    if (c > 0) {
      common++;
      counts.set(t, c - 1);
    }
  }
  return common;
}

export function tokenF1(prediction: string, answer: string): number {
  const p = answerTokens(prediction);
  const a = answerTokens(answer);
  if (p.length === 0 && a.length === 0) return 1;
  if (p.length === 0 || a.length === 0) return 0;
  const common = overlap(p, a);
  if (common === 0) return 0;
  const precision = common / p.length;
  const recall = common / a.length;
  return (2 * precision * recall) / (precision + recall);
}

export function tokenRecall(prediction: string, answer: string): number {
  const a = answerTokens(answer);
  if (a.length === 0) return 1;
  return overlap(answerTokens(prediction), a) / a.length;
}

function ngrams(tokens: string[], n: number): Map<string, number> {
  const m = new Map<string, number>();
  for (let i = 0; i + n <= tokens.length; i++) {
    const g = tokens.slice(i, i + n).join('\u0001');
    m.set(g, (m.get(g) ?? 0) + 1);
  }
  return m;
}

/** Sentence-level BLEU-n against one reference (tokens: lowercase, punctuation removed). */
export function bleu(candidate: string, reference: string, n = 4): number {
  const c = basicTokens(candidate);
  const r = basicTokens(reference);
  if (c.length === 0) return 0;
  let logSum = 0;
  for (let k = 1; k <= n; k++) {
    const cg = ngrams(c, k);
    const rg = ngrams(r, k);
    let clipped = 0;
    let total = 0;
    for (const [g, cnt] of cg) {
      clipped += Math.min(cnt, rg.get(g) ?? 0);
      total += cnt;
    }
    if (total === 0 || clipped === 0) return 0;
    logSum += Math.log(clipped / total);
  }
  const bp = c.length >= r.length ? 1 : Math.exp(1 - r.length / c.length);
  return bp * Math.exp(logSum / n);
}

function lcsLength(a: string[], b: string[]): number {
  const dp = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    let prev = 0;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j]!;
      dp[j] = a[i - 1] === b[j - 1] ? prev + 1 : Math.max(dp[j]!, dp[j - 1]!);
      prev = tmp;
    }
  }
  return dp[b.length]!;
}

export function rougeL(candidate: string, reference: string, beta = 1): number {
  const c = basicTokens(candidate);
  const r = basicTokens(reference);
  if (c.length === 0 || r.length === 0) return 0;
  const lcs = lcsLength(c, r);
  if (lcs === 0) return 0;
  const p = lcs / c.length;
  const rec = lcs / r.length;
  return ((1 + beta * beta) * p * rec) / (rec + beta * beta * p);
}

/**
 * Pull a closed answer out of free text. Options are either single letters
 * (multiple choice) or short answer texts (yes/no, named options). Returns the
 * matching option as given, or null when the response commits to none of them.
 */
export function extractClosedAnswer(response: string, options: readonly string[]): string | null {
  const text = response.trim();
  const letters = options.every((o) => /^[A-Za-z]$/.test(o));
  if (letters) {
    const m = text.match(/^(?:answer\s*[:-]?\s*)?\(?([A-Za-z])(?:[).:\s]|$)/i);
    if (m) {
      const hit = options.find((o) => o.toLowerCase() === m[1]!.toLowerCase());
      if (hit) return hit;
    }
    return null;
  }
  const norm = normalizeAnswer(text.replace(/^answer\s*[:-]?/i, ''));
  // 1) the response starts with an option
  const sorted = [...options].sort((a, b) => normalizeAnswer(b).length - normalizeAnswer(a).length);
  for (const o of sorted) {
    const no = normalizeAnswer(o);
    if (no.length > 0 && (norm === no || norm.startsWith(`${no} `))) return o;
  }
  // 2) exactly one multi-word option appears anywhere in the response
  const contained = sorted.filter((o) => {
    const no = normalizeAnswer(o);
    return no.includes(' ') && ` ${norm} `.includes(` ${no} `);
  });
  if (contained.length === 1) return contained[0]!;
  return null;
}

export interface ClosedItem {
  response: string;
  answer: string;
  options: readonly string[];
}

export interface ClosedSummary {
  accuracy: number;
  correct: number[];
  extracted: (string | null)[];
  /** Responses that committed to no option (scored as wrong). */
  unparsed: number;
  /** Share of parsed yes/no answers that were "yes" (bias check); NaN without yes/no items. */
  yesRatio: number;
}

export function closedVqaSummary(items: readonly ClosedItem[]): ClosedSummary {
  const extracted = items.map((it) => extractClosedAnswer(it.response, it.options));
  const correct = extracted.map((e, i) => (e !== null && normalizeAnswer(e) === normalizeAnswer(items[i]!.answer) ? 1 : 0));
  let yes = 0;
  let yn = 0;
  extracted.forEach((e) => {
    if (e === null) return;
    const n = normalizeAnswer(e);
    if (n === 'yes' || n === 'no') {
      yn++;
      if (n === 'yes') yes++;
    }
  });
  return {
    accuracy: items.length === 0 ? NaN : correct.reduce<number>((a, b) => a + b, 0) / items.length,
    correct,
    extracted,
    unparsed: extracted.filter((e) => e === null).length,
    yesRatio: yn === 0 ? NaN : yes / yn,
  };
}
