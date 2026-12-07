/**
 * Settings and result tables for the object-hallucination benchmark (CHAIR and POPE) in
 * the foundation benchmark panel. The panel owns the models, the image folder, Run and
 * the stored records; the scoring is in src/lib/foundation/eval/hallucination.ts.
 */

import { FLORENCE_TASKS, type FlorenceTask } from '../lib/foundation/florence';
import { POPE_STRATEGIES, type PopeStrategy } from '../lib/foundation/eval/pope';
import type { HallucinationModelResult, HallucinationSettings, VocabularyChoice } from '../lib/foundation/eval/hallucination';
import { count } from '../lib/ui/format';
import { Badge } from './ui/Badge';
import { FilePicker } from './ui/FilePicker';
import { Checkbox, Input, Select } from './ui/Input';

function fmt(n: number | undefined, d = 3): string {
  return n !== undefined && Number.isFinite(n) ? n.toFixed(d) : '—';
}

const VOCABULARY_LABEL: Record<VocabularyChoice, string> = {
  medical: 'Medical findings and anatomy (negation-aware)',
  coco: 'COCO, 80 everyday objects',
  custom: 'Custom vocabulary (JSON)',
};

export function HallucinationSettingsForm({
  value,
  onChange,
  onVocabularyFile,
  hasFlorence,
  hasChat,
}: {
  value: HallucinationSettings;
  onChange(v: HallucinationSettings): void;
  onVocabularyFile(f: File | null): void;
  hasFlorence: boolean;
  hasChat: boolean;
}) {
  const set = (patch: Partial<HallucinationSettings>) => onChange({ ...value, ...patch });
  const toggleStrategy = (s: PopeStrategy) =>
    set({ strategies: POPE_STRATEGIES.filter((x) => (x === s ? !value.strategies.includes(s) : value.strategies.includes(x))) });
  return (
    <div className="space-y-2 text-body-sm" data-testid="foundation-bench-hallucination-settings">
      <label className="flex flex-wrap items-center gap-2 text-muted">
        Object vocabulary
        <Select
          value={value.vocabulary}
          onChange={(e) => set({ vocabulary: e.target.value as VocabularyChoice })}
          data-testid="foundation-bench-vocabulary"
        >
          {(Object.keys(VOCABULARY_LABEL) as VocabularyChoice[]).map((k) => (
            <option key={k} value={k}>
              {VOCABULARY_LABEL[k]}
            </option>
          ))}
        </Select>
      </label>
      {value.vocabulary === 'custom' && (
        <FilePicker
          label='Vocabulary JSON ({ "name", "negation", "objects": [{ "name", "synonyms" }] })'
          accept=".json,application/json"
          testId="foundation-bench-vocabulary-file"
          onFiles={(f) => onVocabularyFile(f[0] ?? null)}
        />
      )}
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-muted">POPE sampling</span>
        {POPE_STRATEGIES.map((s) => (
          <Checkbox
            key={s}
            checked={value.strategies.includes(s)}
            onChange={() => toggleStrategy(s)}
            label={s}
            data-testid={`foundation-bench-pope-${s}`}
          />
        ))}
        <label className="flex items-center gap-2 text-muted">
          Objects asked per image
          <Input
            type="number"
            min={1}
            className="w-16 tabular-nums"
            value={value.perImage}
            onChange={(e) => set({ perImage: Math.max(1, Math.floor(Number(e.target.value)) || 1) })}
          />
        </label>
        <label className="flex items-center gap-2 text-muted">
          Seed
          <Input
            type="number"
            className="w-20 tabular-nums"
            value={value.seed}
            onChange={(e) => set({ seed: Math.floor(Number(e.target.value)) || 0 })}
            data-testid="foundation-bench-seed"
          />
        </label>
      </div>
      {hasChat && (
        <div className="flex flex-wrap gap-3">
          <label className="flex min-w-64 flex-1 items-center gap-2 text-muted">
            Caption prompt
            <Input className="flex-1" value={value.captionPrompt} onChange={(e) => set({ captionPrompt: e.target.value })} />
          </label>
          <label className="flex min-w-64 flex-1 items-center gap-2 text-muted">
            After each question
            <Input className="flex-1" value={value.answerSuffix} onChange={(e) => set({ answerSuffix: e.target.value })} />
          </label>
        </div>
      )}
      {hasFlorence && (
        <label className="flex flex-wrap items-center gap-2 text-muted">
          Florence-2 caption task
          <Select value={value.captionTask} onChange={(e) => set({ captionTask: e.target.value as FlorenceTask })}>
            {FLORENCE_TASKS.filter((t) => t.output === 'text').map((t) => (
              <option key={t.token} value={t.token}>
                {t.label}
              </option>
            ))}
          </Select>
          <span>Objects come from object detection; POPE answers are derived from both.</span>
        </label>
      )}
    </div>
  );
}

export function HallucinationResultsView({ results, datasetName }: { results: HallucinationModelResult[]; datasetName: string }) {
  const unknown = [...new Set(results.flatMap((r) => r.report.unknownGroundTruth))];
  const images = results[0]?.report.captions.length ?? 0;
  return (
    <div className="space-y-2" data-testid="foundation-bench-hallucination-results">
      <div className="text-body-sm text-muted">
        {datasetName}: {count(images, 'image')}. CHAIR: lower is better. POPE: higher accuracy is better; a yes share far from 0.5 shows a bias.
      </div>
      {unknown.length > 0 && (
        <div className="text-body-sm text-muted">
          Not in the vocabulary, so ignored: {unknown.slice(0, 8).join(', ')}
          {unknown.length > 8 ? ` and ${unknown.length - 8} more` : ''}.
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-caption" data-testid="foundation-bench-chair">
          <thead className="text-left text-muted">
            <tr>
              <th>Model</th>
              <th title="Hallucinated object mentions / all object mentions">CHAIRi</th>
              <th title="Share of captions with at least one hallucinated object">CHAIRs</th>
              <th title="Ground-truth objects mentioned / all ground-truth objects">Recall</th>
              <th>Mentions</th>
              <th title="CHAIR on the object detection labels (Florence-2)">CHAIRi objects</th>
              <th>CHAIRs objects</th>
              <th>s / image</th>
            </tr>
          </thead>
          <tbody>
            {results.map((r) => (
              <tr key={r.label} className="border-t border-line">
                <td>{r.label}</td>
                <td data-testid="foundation-bench-chairi">{fmt(r.report.chair.chairI)}</td>
                <td data-testid="foundation-bench-chairs">{fmt(r.report.chair.chairS)}</td>
                <td>{fmt(r.report.chair.recall)}</td>
                <td>{r.report.chair.mentions}</td>
                <td>{fmt(r.report.chairObjects?.chairI)}</td>
                <td>{fmt(r.report.chairObjects?.chairS)}</td>
                <td>{fmt(r.msPerImage / 1000, 1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {results.some((r) => r.report.pope.length > 0) && (
        <div className="overflow-x-auto">
          <table className="w-full text-caption" data-testid="foundation-bench-pope">
            <thead className="text-left text-muted">
              <tr>
                <th>Model</th>
                <th>Sampling</th>
                <th>Questions</th>
                <th>Accuracy</th>
                <th title="Of the yes answers, share that were right">Precision</th>
                <th title="Of the objects present, share answered yes">Recall</th>
                <th>F1</th>
                <th title="Share of yes answers; 0.5 on a balanced set means no bias">Yes share</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {results.flatMap((r) =>
                r.report.pope.map((p) => (
                  <tr key={`${r.label}|${p.strategy}`} className="border-t border-line">
                    <td>{r.label}</td>
                    <td>{p.strategy}</td>
                    <td>{p.scores.n}</td>
                    <td data-testid="foundation-bench-pope-accuracy">{fmt(p.scores.accuracy)}</td>
                    <td>{fmt(p.scores.precision)}</td>
                    <td>{fmt(p.scores.recall)}</td>
                    <td>{fmt(p.scores.f1)}</td>
                    <td>{fmt(p.scores.yesRatio, 2)}</td>
                    <td>{p.derived && <Badge variant="warn" title="Florence-2 does not answer questions: yes means the object was detected or named in the caption">derived</Badge>}</td>
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
