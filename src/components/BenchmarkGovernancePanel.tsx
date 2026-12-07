/**
 * Benchmark governance sub-panel (Phase 4): generate a model card for the
 * loaded model and a local-results addendum per scored model, lock the scored
 * reference set (case list and labels) and a versioned benchmark definition
 * bound to it, download the reproducibility bundle, and draft the CLAIM 2024
 * checklist from what TAMIAS measured.
 */

import { useState } from 'react';
import { ClipboardList, FileArchive, FileText, Fingerprint, Lock } from 'lucide-react';
import { buildModelCard, modelCardToMarkdown } from '../lib/registry/model-card';
import { validateOnnx } from '../lib/registry/onnx-validate';
import { lockDefinition, type BenchmarkDefinition } from '../lib/benchmark/definition';
import { computeDatasetLockV2 } from '../lib/datasets/lock';
import { buildBenchmarkBundle, bundleZip, scoredCasesDataset } from '../lib/benchmark/bundle';
import { buildClaimChecklist, claimChecklistToMarkdown } from '../lib/benchmark/claim-checklist';
import { buildModelRecord } from '../lib/registry/model-record';
import { environmentRows, runtimeEnvironment } from '../lib/benchmark/runtime-log';
import { useAppStore } from '../lib/state/store';
import { auditNetwork } from '../lib/benchmark/network-log';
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

const PHI_KIND = {
  mrn: 'record numbers',
  ssn: 'social security numbers',
  date: 'dates',
  'name-like': 'names',
  phone: 'phone numbers',
  email: 'email addresses',
} as const;

interface Props {
  profileId: string | null;
  entries: RegistryEntry[];
  loadedModel: ModelRecord | null;
  reference: ReferenceSnapshot | null;
  records: BenchmarkRecord[];
}

export function BenchmarkGovernancePanel({ profileId, entries, loadedModel, reference, records }: Props) {
  const [notice, setNotice] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const backend = useAppStore((st) => st.backend);

  if (!profileId) return null;

  const environment = () =>
    environmentRows(runtimeEnvironment(backend, navigator), backend?.provider ?? 'not resolved', __APP_VERSION__);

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

  async function onBenchmarkDefinition() {
    const now = new Date().toISOString();
    const scored = records.length ? scoredCasesDataset(records) : null;
    const lock = scored ? await computeDatasetLockV2(scored.dataset, scored.fileHashes, now) : undefined;
    const def: BenchmarkDefinition = {
      schema: 'tamias.benchmarkdef.v1',
      id: crypto.randomUUID(),
      name: reference?.label ?? 'benchmark',
      version: '1',
      task: scored?.dataset.task ?? 'segmentation',
      datasetName: scored ? scored.dataset.name : (reference?.label ?? 'captured-reference'),
      modelHashes: entries.map((e) => e.hash),
      metricConfig: { surface: true },
      locked: false,
      createdAt: now,
    };
    const locked = lockDefinition(def, lock);
    downloadText('tamias-benchmark-definition.json', JSON.stringify(locked, null, 2), 'application/json');
    setNotice(
      `Locked the benchmark definition with ${count(locked.modelHashes.length, 'model')}` +
        (lock ? `, bound to the reference set of ${count(lock.caseCount, 'case')}.` : '.')
    );
  }

  async function onReferenceLock() {
    const { dataset, fileHashes } = scoredCasesDataset(records);
    const lock = await computeDatasetLockV2(dataset, fileHashes, new Date().toISOString());
    downloadText('tamias-reference-lock.json', JSON.stringify(lock, null, 2), 'application/json');
    setNotice(`Locked the reference set: ${count(lock.caseCount, 'case')}, fingerprint ${lock.fingerprint.slice(0, 12)}…`);
  }

  async function onBundle() {
    const now = new Date();
    const dataset = loadDicomDataset(profileId!);
    const bundle = await buildBenchmarkBundle({
      profileName: profileId!,
      records,
      entries,
      runtimeSamples: listRuntimeSamples(profileId!),
      ...(dataset ? { dataset } : {}),
      environment: environment(),
      appVersion: __APP_VERSION__,
      generatedAt: now.toISOString(),
      definitionId: crypto.randomUUID(),
      surface: true,
      network: auditNetwork(
        performance.getEntriesByType('resource').map((e) => ({ url: e.name, method: 'GET' })),
        location.origin
      ),
    });
    const zip = bundleZip(bundle, now);
    const url = URL.createObjectURL(new Blob([zip as Uint8Array<ArrayBuffer>], { type: 'application/zip' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `tamias-benchmark-bundle-${now.toISOString().slice(0, 10)}.zip`;
    a.click();
    URL.revokeObjectURL(url);
    setNotice(`Bundle written: ${count(bundle.files.length, 'file')}, reference set ${bundle.lock.fingerprint.slice(0, 12)}…`);
    setWarning(
      bundle.identifierWarnings.length
        ? `Some case or file names look like ${[...new Set(bundle.identifierWarnings.map((w) => PHI_KIND[w.kind]))].join(', ')}` +
            ' (see privacy-check.json). Rename them before sharing the bundle.'
        : null
    );
  }

  async function onClaim() {
    const now = new Date().toISOString();
    const dataset = loadDicomDataset(profileId!);
    const scored = records.length ? scoredCasesDataset(records) : null;
    const used = new Set(records.map((r) => r.model.sha256));
    const items = buildClaimChecklist({
      models: entries.filter((e) => used.has(e.hash)).map((e) => buildModelRecord(e, now)),
      records,
      runtime: summarizeRuntime(listRuntimeSamples(profileId!)),
      ...(dataset ? { dataset } : {}),
      ...(scored ? { lock: await computeDatasetLockV2(scored.dataset, scored.fileHashes, now) } : {}),
      environment: environment(),
      appVersion: __APP_VERSION__,
    });
    downloadText('claim-2024-checklist.md', claimChecklistToMarkdown(items, now), 'text/markdown');
    const filled = items.filter((i) => i.status !== 'authors').length;
    setNotice(`CLAIM 2024 draft: ${filled} of ${items.length} topics pre-filled; the rest are for the authors.`);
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
      description:
        'A locked, versioned JSON of the task, the registered models and the metric settings, bound to the reference-set lock of the scored cases.',
      button: (
        <ActionButton
          onClick={() => void onBenchmarkDefinition()}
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
      description:
        'Hashes of the scored case list, their labels and files, so results can be checked against the same set.',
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
    {
      title: 'Reproducibility bundle',
      description:
        'One ZIP with the locked definition, reference lock, model records, dataset manifest, every result, the runtime log, the environment, the report and SHA-256 checksums. No images.',
      button: (
        <ActionButton
          onClick={() => void onBundle()}
          disabled={records.length === 0}
          reason="Score or import results first."
          wrapperClassName="justify-end"
        >
          <FileArchive /> Download bundle
        </ActionButton>
      ),
    },
    {
      title: 'CLAIM 2024 checklist',
      description:
        'A Markdown draft of the CLAIM 2024 topics, pre-filled with what TAMIAS knows: data, de-identification, acquisition, model, software, metrics, case flow and failures.',
      button: (
        <ActionButton onClick={() => void onClaim()} wrapperClassName="justify-end">
          <ClipboardList /> Draft checklist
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
      {warning && (
        <InlineMessage tone="warning" role="alert">
          {warning}
        </InlineMessage>
      )}
      {notice && (
        <InlineMessage tone="success" role="status">
          {notice}
        </InlineMessage>
      )}
    </section>
  );
}
