/**
 * Benchmark governance sub-panel (Phase 4): generate a model card for the
 * loaded model, create + lock a versioned benchmark definition from the
 * registry, and compute a reference-set lock (content fingerprint) over the
 * scored cases so a benchmark is reproducible against a fixed reference set.
 */

import { useState } from 'react';
import { FileText, Lock, Fingerprint } from 'lucide-react';
import { buildModelCard, modelCardToMarkdown } from '../lib/registry/model-card';
import { validateOnnx } from '../lib/registry/onnx-validate';
import { lockDefinition, type BenchmarkDefinition } from '../lib/benchmark/definition';
import { computeDatasetLock } from '../lib/datasets/lock';
import type { DatasetManifest, CaseManifest } from '../lib/datasets/manifest';
import type { RegistryEntry } from '../lib/registry/registry';
import type { ModelRecord } from '../lib/state/store';
import type { ReferenceSnapshot } from '../lib/state/benchmarkStore';
import type { BenchmarkRecord } from '../lib/benchmark/types';
import { downloadText } from '../lib/ui/download';
import { modelCardAddendum } from '../lib/registry/model-card-addendum';
import { listRuntimeSamples, summarizeRuntime } from '../lib/benchmark/runtime-log';
import { loadDicomDataset } from '../lib/datasets/dicom-manifest';
import { ActionButton } from './ui/Button';
import { InlineMessage } from './ui/Panel';
import { count } from '../lib/ui/format';

interface Props {
  profileId: string | null;
  entries: RegistryEntry[];
  loadedModel: ModelRecord | null;
  reference: ReferenceSnapshot | null;
  records: BenchmarkRecord[];
}

export function BenchmarkGovernancePanel({ profileId, entries, loadedModel, reference, records }: Props) {
  const [notice, setNotice] = useState<string | null>(null);

  if (!profileId) return null;

  function onModelCard() {
    if (!loadedModel) return;
    // Carry the intended-use / limitations captured at registration time.
    const entry = entries.find((e) => e.hash === loadedModel.hash);
    const card = buildModelCard({
      manifest: loadedModel.manifest,
      validation: validateOnnx(loadedModel.bytes),
      ...(entry?.intendedUse ? { intendedUse: entry.intendedUse } : {}),
      ...(entry?.limitations ? { limitations: entry.limitations } : {}),
      generatedAt: new Date().toISOString(),
    });
    downloadText(
      `model-card-${loadedModel.manifest.name.replace(/\s+/g, '_')}.md`,
      modelCardToMarkdown(card),
      'text/markdown'
    );
    setNotice(`Model card generated for "${loadedModel.manifest.name}".`);
  }

  function onAddendum() {
    const now = new Date().toISOString();
    const runtime = summarizeRuntime(listRuntimeSamples(profileId!));
    const dataset = loadDicomDataset(profileId!);
    const models = new Map(records.map((r) => [`${r.model.sha256}|${r.model.name}|${r.model.version}`, r.model]));
    const md = [...models.values()]
      .map((model) => modelCardAddendum({ model, records, runtime, ...(dataset ? { dataset } : {}), generatedAt: now }))
      .join('\n---\n\n');
    downloadText('model-card-addendum.md', md, 'text/markdown');
    setNotice(`Local results addendum written for ${count(models.size, 'model')}.`);
  }

  function onBenchmarkDefinition() {
    const def: BenchmarkDefinition = {
      schema: 'tamias.benchmarkdef.v1',
      id: crypto.randomUUID(),
      name: reference?.label ?? 'benchmark',
      version: '1',
      task: 'segmentation',
      datasetName: reference?.label ?? 'captured-reference',
      modelHashes: entries.map((e) => e.hash),
      metricConfig: { surface: true },
      locked: false,
      createdAt: new Date().toISOString(),
    };
    const locked = lockDefinition(def);
    downloadText('tamias-benchmark-definition.json', JSON.stringify(locked, null, 2), 'application/json');
    setNotice(`Locked the benchmark definition with ${count(locked.modelHashes.length, 'model')}.`);
  }

  async function onReferenceLock() {
    const seen = new Set<string>();
    const cases: CaseManifest[] = [];
    for (const r of records) {
      if (seen.has(r.case.caseId)) continue;
      seen.add(r.case.caseId);
      cases.push({
        caseId: r.case.caseId,
        imageName: r.case.imageName,
        groundTruthAvailable: !!r.case.referenceName,
        ...(r.case.referenceName ? { referenceLabelName: r.case.referenceName } : {}),
      });
    }
    const ds: DatasetManifest = {
      schema: 'tamias.dataset.v1',
      name: 'scored-cases',
      task: 'segmentation',
      cases,
    };
    const fileHashes: Record<string, string> = {};
    for (const r of records) {
      if (r.case.imageSha256) fileHashes[r.case.imageName] = r.case.imageSha256;
    }
    const lock = await computeDatasetLock(ds, fileHashes, new Date().toISOString());
    downloadText('tamias-reference-lock.json', JSON.stringify(lock, null, 2), 'application/json');
    setNotice(`Locked the reference set: ${count(lock.caseCount, 'case')}, fingerprint ${lock.fingerprint.slice(0, 12)}…`);
  }

  const actions = [
    {
      title: 'Model card',
      description: 'A Markdown card for the model loaded in Radiology: inputs, outputs, ONNX check, intended use.',
      button: (
        <ActionButton
          onClick={onModelCard}
          disabled={!loadedModel}
          reason="Load a model in Radiology first."
          wrapperClassName="justify-end"
        >
          <FileText /> Download model card
        </ActionButton>
      ),
    },
    {
      title: 'Model card addendum',
      description:
        'The local results of each scored model, as Markdown to add to its model card: scores, subgroups, runtime per environment, and what was not measured.',
      button: (
        <ActionButton
          onClick={onAddendum}
          disabled={records.length === 0}
          reason="Score or import results first."
          wrapperClassName="justify-end"
        >
          <FileText /> Download addendum
        </ActionButton>
      ),
    },
    {
      title: 'Benchmark definition',
      description: 'A locked, versioned JSON of the task, the registered models and the metric settings.',
      button: (
        <ActionButton
          onClick={onBenchmarkDefinition}
          disabled={entries.length === 0}
          reason="Add a model under Models first."
          wrapperClassName="justify-end"
        >
          <Lock /> Lock definition
        </ActionButton>
      ),
    },
    {
      title: 'Reference set',
      description: 'A content fingerprint of the scored cases, so results can be reproduced on the same set.',
      button: (
        <ActionButton
          onClick={() => void onReferenceLock()}
          disabled={records.length === 0}
          reason="Score or import results first."
          wrapperClassName="justify-end"
        >
          <Fingerprint /> Lock reference set
        </ActionButton>
      ),
    },
  ];

  return (
    <section className="space-y-2">
      <ul className="divide-y divide-line">
        {actions.map((a) => (
          <li key={a.title} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2 first:pt-0 last:pb-0">
            <div className="min-w-0 max-w-[60ch]">
              <div className="text-body font-medium text-fg">{a.title}</div>
              <p className="text-body-sm text-muted">{a.description}</p>
            </div>
            {a.button}
          </li>
        ))}
      </ul>
      {notice && (
        <InlineMessage tone="success" role="status">
          {notice}
        </InlineMessage>
      )}
    </section>
  );
}
