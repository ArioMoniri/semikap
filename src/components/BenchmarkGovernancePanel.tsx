/**
 * Benchmark governance sub-panel (Phase 4): generate a model card for the
 * loaded model and a local-results addendum per scored model, freeze the
 * scored reference set (case list and labels) and a versioned comparison
 * definition bound to it, download the reproducibility bundle, and draft the
 * CLAIM 2024 checklist from what TAMIAS measured. Each output shows once what
 * it needs is there; a checklist says what is missing (UX spec §5, rule 3).
 */

import { useState, type ReactNode } from 'react';
import { ClipboardList, FileArchive, FileText, Fingerprint, Lock } from 'lucide-react';
import { buildModelCard, modelCardFromRegistry, modelCardToMarkdown, type ModelCard } from '../lib/registry/model-card';
import { validateOnnx } from '../lib/registry/onnx-validate';
import { comparisonModelHashes, lockDefinition, type BenchmarkDefinition } from '../lib/benchmark/definition';
import { computeDatasetLockV2 } from '../lib/datasets/lock';
import { buildBenchmarkBundle, bundleZip, scanIdentifiers, scoredCasesDataset } from '../lib/benchmark/bundle';
import { sanitizeForExport } from '../lib/benchmark/export-privacy';
import type { PhiWarning } from '../lib/benchmark/network-log';
import { profileSalt } from '../lib/workspace/profiles';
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
import type { StoredDicomDataset } from '../lib/datasets/dicom-manifest';
import { Button } from './ui/Button';
import { Select } from './ui/Input';
import { PrerequisiteLink, Prerequisites } from './ui/Prerequisites';
import { governancePrerequisites } from '../lib/ui/prerequisites';
import { InlineMessage } from './ui/Panel';
import { count } from '../lib/ui/format';
import { identifierKinds } from '../lib/ui/identifiers';


interface Props {
  profileId: string | null;
  entries: RegistryEntry[];
  loadedModel: ModelRecord | null;
  reference: ReferenceSnapshot | null;
  records: BenchmarkRecord[];
  /**
   * A saved comparison's Report: Freeze comparison freezes its models under
   * its name, and `records` are its results that count (newest per model and case).
   */
  comparison?: { name: string; models: readonly { id: string }[] };
  /**
   * The dataset manifest downloads include, from Library: a comparison's own
   * dataset at the version it used, or the one moved from Evaluate.
   */
  dataset?: StoredDicomDataset | null;
}

export function BenchmarkGovernancePanel({ profileId, entries, loadedModel, reference, records, comparison, dataset = null }: Props) {
  const [notice, setNotice] = useState<string | null>(null);
  /** Which model the card is for: the loaded one, or a registered (cached) one. Empty: the default. */
  const [cardHash, setCardHash] = useState('');
  /** Identifier warnings of the names, waiting for the user to confirm the bundle. */
  const [pendingBundle, setPendingBundle] = useState<PhiWarning[] | null>(null);
  const backend = useAppStore((st) => st.backend);

  if (!profileId) return null;

  /** Records and DICOM manifest as every download here shows them (pseudonyms, no patient ids). */
  const exportView = () => sanitizeForExport(records, dataset, { salt: profileSalt(profileId) });

  const environment = () =>
    environmentRows(runtimeEnvironment(backend, navigator), backend?.provider ?? 'not resolved', __APP_VERSION__);

  // The card can be written for the loaded model or for any registered one:
  // the registry kept the metadata the card needs when the model was added.
  const cardChoices = [
    ...(loadedModel ? [{ hash: loadedModel.hash, label: `${loadedModel.manifest.name} ${loadedModel.manifest.version} (loaded)` }] : []),
    ...entries.filter((e) => e.hash !== loadedModel?.hash).map((e) => ({ hash: e.hash, label: `${e.name} ${e.version}` })),
  ];
  const cardFor = cardChoices.some((c) => c.hash === cardHash) ? cardHash : (cardChoices[0]?.hash ?? '');

  function onModelCard() {
    const now = new Date().toISOString();
    const entry = entries.find((e) => e.hash === cardFor);
    let card: ModelCard;
    if (loadedModel && loadedModel.hash === cardFor) {
      // Carry the intended-use / limitations captured at registration time.
      card = buildModelCard({
        manifest: loadedModel.manifest,
        validation: validateOnnx(loadedModel.bytes),
        ...(entry?.intendedUse ? { intendedUse: entry.intendedUse } : {}),
        ...(entry?.limitations ? { limitations: entry.limitations } : {}),
        generatedAt: now,
      });
    } else if (entry) {
      card = modelCardFromRegistry(entry, now);
    } else {
      return;
    }
    downloadText(`model-card-${card.name.replace(/\s+/g, '_')}.md`, modelCardToMarkdown(card), 'text/markdown');
    setNotice(`Model card generated for "${card.name}".`);
  }

  async function onAddendum() {
    const now = new Date().toISOString();
    const runtime = summarizeRuntime(await listRuntimeSamples(profileId!));
    const { records: view, dataset } = await exportView();
    const models = new Map(view.map((r) => [`${r.model.sha256}|${r.model.name}|${r.model.version}`, r.model]));
    const md = [...models.values()]
      .map((model) => modelCardAddendum({ model, records: view, runtime, ...(dataset ? { dataset } : {}), generatedAt: now }))
      .join('\n---\n\n');
    downloadText('model-card-addendum.md', md, 'text/markdown');
    setNotice(`Local results addendum written for ${count(models.size, 'model')}.`);
  }

  async function onBenchmarkDefinition() {
    const now = new Date().toISOString();
    const { records: view } = await exportView();
    const scored = view.length ? scoredCasesDataset(view) : null;
    const lock = scored ? await computeDatasetLockV2(scored.dataset, scored.fileHashes, now) : undefined;
    // A comparison freezes its own models (by weights hash, or name@version
    // for imported results); otherwise every registered model.
    const modelHashes = comparison ? comparisonModelHashes(comparison.models, records) : entries.map((e) => e.hash);
    const def: BenchmarkDefinition = {
      schema: 'tamias.benchmarkdef.v1',
      id: crypto.randomUUID(),
      name: comparison?.name ?? reference?.label ?? 'benchmark',
      version: '1',
      task: scored?.dataset.task ?? 'segmentation',
      datasetName: scored ? scored.dataset.name : (reference?.label ?? 'captured-reference'),
      modelHashes,
      metricConfig: { surface: true },
      locked: false,
      createdAt: now,
    };
    const locked = lockDefinition(def, lock);
    downloadText('tamias-benchmark-definition.json', JSON.stringify(locked, null, 2), 'application/json');
    setNotice(
      `Froze the comparison with ${count(locked.modelHashes.length, 'model')}` +
        (lock ? `, bound to the reference set of ${count(lock.caseCount, 'case')}.` : '.')
    );
  }

  async function onReferenceLock() {
    const { dataset, fileHashes } = scoredCasesDataset((await exportView()).records);
    const lock = await computeDatasetLockV2(dataset, fileHashes, new Date().toISOString());
    downloadText('tamias-reference-lock.json', JSON.stringify(lock, null, 2), 'application/json');
    setNotice(`Froze the reference set: ${count(lock.caseCount, 'case')}, fingerprint ${lock.fingerprint.slice(0, 12)}…`);
  }

  async function onBundle(confirmed: boolean) {
    // The names are checked before anything is built; nothing downloads until the user confirms.
    const warnings = scanIdentifiers(records);
    if (warnings.length > 0 && !confirmed) {
      setNotice(null);
      setPendingBundle(warnings);
      return;
    }
    setPendingBundle(null);
    const now = new Date();
    const bundle = await buildBenchmarkBundle({
      profileName: profileId!,
      records,
      entries,
      runtimeSamples: await listRuntimeSamples(profileId!),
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
      salt: profileSalt(profileId!),
      identifiersConfirmed: confirmed,
    });
    const zip = bundleZip(bundle, now);
    const url = URL.createObjectURL(new Blob([zip as Uint8Array<ArrayBuffer>], { type: 'application/zip' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `tamias-benchmark-bundle-${now.toISOString().slice(0, 10)}.zip`;
    a.click();
    URL.revokeObjectURL(url);
    setNotice(
      `Bundle written: ${count(bundle.files.length, 'file')}, reference set ${bundle.lock.fingerprint.slice(0, 12)}…` +
        ' Case, image and dataset names are pseudonyms of this profile.'
    );
  }

  async function onClaim() {
    const now = new Date().toISOString();
    const { records: view, dataset } = await exportView();
    const scored = view.length ? scoredCasesDataset(view) : null;
    const used = new Set(view.map((r) => r.model.sha256));
    const items = buildClaimChecklist({
      models: entries.filter((e) => used.has(e.hash)).map((e) => buildModelRecord(e, now)),
      records: view,
      runtime: summarizeRuntime(await listRuntimeSamples(profileId!)),
      ...(dataset ? { dataset } : {}),
      ...(scored ? { lock: await computeDatasetLockV2(scored.dataset, scored.fileHashes, now) } : {}),
      environment: environment(),
      appVersion: __APP_VERSION__,
    });
    downloadText('claim-2024-checklist.md', claimChecklistToMarkdown(items, now), 'text/markdown');
    const filled = items.filter((i) => i.status !== 'authors').length;
    setNotice(`CLAIM 2024 draft: ${filled} of ${items.length} topics pre-filled; the rest are for the authors.`);
  }

  const ready = {
    'model-card': cardChoices.length > 0,
    definition: entries.length > 0,
    'reference-set': records.length > 0,
  };
  const links: Record<keyof typeof ready, ReactNode> = {
    'model-card': <PrerequisiteLink href="#/review/radiology/run">Open a study</PrerequisiteLink>,
    definition: <PrerequisiteLink href="#/library/models">Open Library</PrerequisiteLink>,
    'reference-set': <PrerequisiteLink href="#/evaluate/score">Score cases</PrerequisiteLink>,
  };
  const items = governancePrerequisites({
    loadedModel: ready['model-card'],
    registered: entries.length,
    records: records.length,
  }).map((i) => ({ ...i, action: links[i.id as keyof typeof ready] }));

  // Each output names the checklist item it needs (null: always available).
  const actions: { needs: keyof typeof ready | null; title: string; description: string; button: ReactNode }[] = [
    {
      needs: 'model-card',
      title: 'Model card',
      description: 'A Markdown card for a loaded or registered model: inputs, outputs, ONNX check, intended use.',
      button: (
        <div className="flex flex-wrap items-center gap-2">
          {cardChoices.length > 1 && (
            <Select aria-label="Model for the card" value={cardFor} onChange={(e) => setCardHash(e.target.value)} className="w-56">
              {cardChoices.map((c) => (
                <option key={c.hash} value={c.hash}>
                  {c.label}
                </option>
              ))}
            </Select>
          )}
          <Button onClick={onModelCard}>
            <FileText /> Download model card
          </Button>
        </div>
      ),
    },
    {
      needs: 'reference-set',
      title: 'Model card addendum',
      description:
        'The local results of each scored model, as Markdown to add to its model card: scores, subgroups, runtime per environment, and what was not measured.',
      button: (
        <Button onClick={() => void onAddendum()}>
          <FileText /> Download addendum
        </Button>
      ),
    },
    {
      needs: 'definition',
      title: 'Benchmark definition',
      description:
        `A frozen, versioned JSON of the task, ${comparison ? "this comparison's models" : 'the registered models'} and the metric settings, bound to the frozen reference set of the scored cases.`,
      button: (
        <Button onClick={() => void onBenchmarkDefinition()}>
          <Lock /> Freeze comparison
        </Button>
      ),
    },
    {
      needs: 'reference-set',
      title: 'Reference set',
      description:
        'Hashes of the scored case list, their labels and files, so results can be checked against the same set.',
      button: (
        <Button onClick={() => void onReferenceLock()}>
          <Fingerprint /> Freeze reference set
        </Button>
      ),
    },
    {
      needs: 'reference-set',
      title: 'Reproducibility bundle',
      description:
        `One ZIP with the frozen definition and reference set, model records, dataset manifest, ${comparison ? `the ${count(records.length, 'result')} that count (newest per model and case)` : 'every result'}, the runtime log, the environment, the report and SHA-256 checksums. No images.`,
      button: (
        <Button onClick={() => void onBundle(false)}>
          <FileArchive /> Download bundle
        </Button>
      ),
    },
    {
      needs: null,
      title: 'CLAIM 2024 checklist',
      description:
        'A Markdown draft of the CLAIM 2024 topics, pre-filled with what TAMIAS knows: data, de-identification, acquisition, model, software, metrics, case flow and failures.',
      button: (
        <Button onClick={() => void onClaim()}>
          <ClipboardList /> Draft checklist
        </Button>
      ),
    },
  ];
  const shown = actions.filter((a) => a.needs === null || ready[a.needs]);

  return (
    <section className="space-y-3">
      <Prerequisites title="Each output needs one step first" items={items} />
      <ul className="divide-y divide-line">
        {shown.map((a) => (
          <li key={a.title} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2 first:pt-0 last:pb-0">
            <div className="min-w-0 max-w-[60ch]">
              <div className="text-body font-medium text-fg">{a.title}</div>
              <p className="text-body-sm text-muted">{a.description}</p>
            </div>
            {a.button}
          </li>
        ))}
      </ul>
      {pendingBundle && (
        <InlineMessage tone="warning" role="alert">
          <p>
            Some case, image or dataset names look like{' '}
            {identifierKinds(pendingBundle)} (for example{' '}
            {pendingBundle.map((w) => w.sample).slice(0, 3).join(', ')}). The bundle replaces every name with a
            pseudonym of this profile and leaves patient ids out, but check the names before sharing it.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="xs" onClick={() => void onBundle(true)}>
              <FileArchive /> Download bundle with pseudonyms
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setPendingBundle(null)}>
              Cancel
            </Button>
          </div>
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
