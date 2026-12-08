/**
 * A comparison's freeze, on its Report tab (issue #97, UX spec §12): Freeze
 * pins the exact results, the reference set, the label list and the settings
 * by their SHA-256 (lib/benchmark/freeze.ts). A frozen comparison offers its
 * reproducibility bundle (BundleSheet) and Check a bundle, which re-hashes a
 * bundle file on this device. Before freezing there is one prerequisite line,
 * not a disabled button. The history lists every freeze and unfreeze.
 */

import { useEffect, useId, useRef, useState } from 'react';
import { FileArchive, Lock } from 'lucide-react';
import { checkBundle, checkText, labelListText, type BundleCheck } from '../../lib/benchmark/bundle';
import type { Comparison } from '../../lib/benchmark/comparisons';
import { freezeState, frozenTime, historyChange, settingsText, type ComparisonSettings, type InputsCheck } from '../../lib/benchmark/freeze';
import type { BenchmarkRecord } from '../../lib/benchmark/types';
import { loadLabelLists } from '../../lib/labels/store';
import type { RegistryEntry } from '../../lib/registry/registry';
import { useComparisonStore } from '../../lib/state/comparisonStore';
import { count } from '../../lib/ui/format';
import { profileSalt } from '../../lib/workspace/profiles';
import { Button } from '../ui/Button';
import { CollapsibleSection } from '../ui/Collapsible';
import { FilePicker } from '../ui/FilePicker';
import { InlineMessage } from '../ui/Panel';
import { BundleSheet } from './BundleSheet';

const H2 = 'text-title font-semibold text-fg';

export function FreezePanel({
  comparison: c,
  all,
  counted,
  settings,
  inputs,
  profileId,
  entries,
}: {
  comparison: Comparison;
  /** Every result the comparison is bound to: what a freeze pins. */
  all: readonly BenchmarkRecord[];
  /** The results that count: what the bundle holds. */
  counted: BenchmarkRecord[];
  /** The analysis settings now (Statistics), frozen with it. */
  settings: ComparisonSettings;
  /** Whether a frozen comparison's results are still the ones it was frozen with (null while checking). */
  inputs: InputsCheck | null;
  profileId: string;
  entries: readonly RegistryEntry[];
}) {
  const freeze = useComparisonStore((s) => s.freeze);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const [check, setCheck] = useState<BundleCheck | null>(null);
  const headingId = useId();
  const f = c.frozen;
  // After Freeze, focus moves to the frozen status, so a screen reader hears it and the keyboard starts there.
  const status = useRef<HTMLParagraphElement>(null);
  const justFroze = useRef(false);
  useEffect(() => {
    if (f && justFroze.current) {
      justFroze.current = false;
      status.current?.focus();
    }
  }, [f]);
  const names = new Map(c.models.map((m) => [m.id, m.name]));

  async function onFreeze() {
    setBusy(true);
    setError(null);
    try {
      const state = await freezeState({
        comparison: c,
        records: all,
        settings,
        salt: profileSalt(profileId),
        labelLists: loadLabelLists(profileId).lists,
        now: new Date().toISOString(),
        definitionId: crypto.randomUUID(),
      });
      justFroze.current = true;
      await freeze(c.id, state);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function onCheck(file: File | undefined) {
    if (!file) return;
    setCheck(await checkBundle(new Uint8Array(await file.arrayBuffer()), c));
  }

  const history = c.history ?? [];
  const freezes = history.filter((e) => e.what === 'frozen');

  return (
    <section aria-labelledby={headingId} className="space-y-2 rounded-sm border border-line bg-panel p-3">
      <h2 id={headingId} className={H2}>
        Freeze and reproduce
      </h2>
      {!f ? (
        <>
          <p className="max-w-[72ch] text-body text-muted">
            Freezing pins this comparison&apos;s results, reference set and settings by their SHA-256, so the verdict
            can be checked later. Its settings are then read-only until you unfreeze it.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="primary" onClick={() => void onFreeze()} disabled={busy}>
              <Lock /> {busy ? 'Freezing…' : 'Freeze comparison'}
            </Button>
            <span className="text-body-sm text-muted" data-testid="bundle-prerequisite">
              Freeze the comparison first to download its reproducibility bundle.
            </span>
          </div>
        </>
      ) : (
        <>
          <p ref={status} tabIndex={-1} className="text-body font-medium text-fg outline-none focus-visible:ring-2 focus-visible:ring-accent" data-testid="frozen-status">
            Frozen {frozenTime(f.at)}. Its results, reference set, settings and verdict are pinned.
          </p>
          <dl className="grid max-w-[72ch] grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 text-body-sm">
            <dt className="text-muted">Results</dt>
            <dd>
              {count(f.recordIds.length, 'result')} from {count(f.files.length, 'file')}
            </dd>
            {f.reference && (
              <>
                <dt className="text-muted">Reference set</dt>
                <dd>{count(f.reference.caseCount, 'case')}</dd>
              </>
            )}
            <dt className="text-muted">Label list</dt>
            <dd data-testid="frozen-label-list">{labelListText(f)}</dd>
            <dt className="text-muted">Settings</dt>
            <dd data-testid="frozen-settings-text">{settingsText(f.settings, names)}</dd>
          </dl>
          <CollapsibleSection title="Fingerprints" className="max-w-[72ch] rounded-sm border border-line">
            <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 text-body-sm" aria-label="SHA-256 of what was frozen">
              <dt className="text-muted">Results</dt>
              <dd className="break-all font-mono">{f.inputsSha256}</dd>
              <dt className="text-muted">Results that count</dt>
              <dd className="break-all font-mono">{f.countedSha256}</dd>
              {f.reference && (
                <>
                  <dt className="text-muted">Reference set</dt>
                  <dd className="break-all font-mono">{f.reference.fingerprint}</dd>
                </>
              )}
              <dt className="text-muted">Label lists</dt>
              <dd className="break-all font-mono">{f.labelStampsSha256}</dd>
              <dt className="text-muted">Settings</dt>
              <dd className="break-all font-mono">{f.settingsSha256}</dd>
              <dt className="text-muted">Statistics</dt>
              <dd className="break-all font-mono">{f.outputsSha256}</dd>
            </dl>
          </CollapsibleSection>
          {inputs && !inputs.same ? (
            <InlineMessage tone="warning">
              The results changed since the comparison was frozen, so a bundle would not match the freeze. Unfreeze it,
              or bring back the original results.
            </InlineMessage>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="primary" onClick={() => setSheet(true)} disabled={!inputs}>
                <FileArchive /> Download reproducibility bundle
              </Button>
              <FilePicker
                label="Bundle to check"
                hideLabel
                buttonLabel="Check a bundle"
                accept=".zip,application/zip"
                onFiles={(files) => void onCheck(files[0])}
              />
            </div>
          )}
          {check && (
            <InlineMessage tone={check.ok ? 'success' : 'danger'} role="status">
              {checkText(check)}
            </InlineMessage>
          )}
        </>
      )}
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
      {history.length > 0 && (
        <CollapsibleSection title="History" trailing={count(freezes.length, 'freeze')} className="rounded-sm border border-line">
          <ul className="space-y-1 text-body-sm" aria-label="Freeze history">
            {[...history].reverse().map((e, i, list) => {
              // The freeze before this one (older), for what changed.
              const before = e.what === 'frozen' ? list.slice(i + 1).find((x) => x.what === 'frozen') : undefined;
              return (
                <li key={`${e.at}-${e.what}`}>
                  <span className="text-fg">
                    {e.what === 'frozen' ? 'Frozen' : 'Unfrozen'} {frozenTime(e.at)}
                  </span>
                  {before && <span className="text-muted"> · {historyChange(before, e)}</span>}
                </li>
              );
            })}
          </ul>
        </CollapsibleSection>
      )}
      {sheet && f && (
        <BundleSheet
          comparison={c}
          frozen={f}
          records={counted}
          profileId={profileId}
          entries={entries}
          onClose={() => setSheet(false)}
        />
      )}
    </section>
  );
}
