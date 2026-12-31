/**
 * Reference versions, under the review queue (#287 PV8, #258 decision 1).
 * Version 1 is the locked reference. Corrections from review ("Reference
 * wrong", "Reference missed it") are saved as the next version, a
 * `reference.versioned` record in the study's audit chain; the locked
 * versions and every number above stay as they are. Each version can be
 * downloaded with every unit's corrected reference, for an after-review
 * analysis or a new study on corrected labels.
 */
import { useMemo, useState } from 'react';
import type { Study } from '../../../lib/plan/study';
import { studyStore } from '../../../lib/state/study-store';
import { asBytes } from '../../../types';
import { saveBytes } from '../../../lib/fs/filesystem';
import type { EvalUnit } from '../../../lib/study/eval-unit';
import { reviewCorrections, type Disposition, type ReviewQueue } from '../../../lib/study/review-queue';
import { referenceVersionFile, referenceVersions, sameCorrections, type ReferenceVersion } from '../../../lib/study/reference-versions';
import { Button } from '../../ui/Button';
import { InlineMessage } from '../../ui/Panel';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function versionText(v: ReferenceVersion): string {
  if (v.number === 1) return 'Version 1: the locked reference';
  const when = v.at ? ` on ${v.at.slice(0, 10)}` : '';
  return `Version ${v.number}: ${plural(v.corrections.length, 'correction')}, saved by ${v.actor ?? 'unknown'}${when}`;
}

export function ReferenceVersions({
  study,
  version,
  queue,
  done,
  units,
  profileId,
  actor,
  onStudy,
}: {
  study: Study;
  version: number;
  queue: ReviewQueue;
  done: ReadonlyMap<string, Disposition>;
  units: readonly EvalUnit[];
  profileId: string;
  actor: string;
  onStudy(s: Study): void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'danger' | 'success'; text: string } | null>(null);
  const versions = useMemo(() => referenceVersions(study, queue.lockSha256), [study, queue.lockSha256]);
  const { corrections, conflicts } = useMemo(() => reviewCorrections(queue, done), [queue, done]);
  const last = versions[versions.length - 1]!;
  const changed = !sameCorrections(last.corrections, corrections) && (corrections.length > 0 || last.number > 1);

  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const s = await studyStore().saveReferenceVersion(profileId, study.id, { version, corrections }, { actor });
      onStudy(s);
      setMessage({ tone: 'success', text: `Saved as reference version ${last.number + 1}. The locked reference did not change.` });
    } catch (e) {
      setMessage({ tone: 'danger', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const download = async (v: ReferenceVersion) => {
    const json = JSON.stringify(referenceVersionFile(study.id, v, units), null, 2);
    await saveBytes(asBytes(new TextEncoder().encode(json)), `reference-v${v.number}-${v.sha256.slice(0, 12)}.json`, 'JSON file', '.json');
  };

  return (
    <section className="space-y-1.5" data-result="reference-versions" data-testid="reference-versions" aria-labelledby="reference-versions-heading">
      <h4 id="reference-versions-heading" className="text-body-sm font-medium text-fg">
        Reference versions
      </h4>
      <p className="text-caption text-subtle">
        Version 1 is the locked reference. It never changes, and the results above always use it. Corrections from review are saved as a new
        version, for an after-review analysis or a new study on corrected labels.
      </p>
      <ol className="space-y-1" aria-label="Reference versions">
        {versions.map((v) => (
          <li key={v.number} className="flex flex-wrap items-center gap-2 text-body-sm text-fg" data-version={v.number}>
            <span>{versionText(v)}</span>
            <span className="font-mono text-caption text-subtle" title={v.sha256}>
              {v.sha256.slice(0, 12)}
            </span>
            <Button size="xs" variant="ghost" onClick={() => void download(v)} aria-label={`Download reference version ${v.number}`}>
              Download
            </Button>
          </li>
        ))}
      </ol>
      <p className="text-body-sm text-muted" data-testid="reference-pending">
        {changed
          ? `Review now asks for ${plural(corrections.length, 'correction')}, not saved yet.`
          : 'No new corrections to save.'}
        {conflicts > 0 ? ` ${plural(conflicts, 'unit or finding', 'units or findings')} left out: their items disagree.` : ''}
      </p>
      {changed ? (
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void save()}>
          Save as reference version {last.number + 1}
        </Button>
      ) : null}
      {message ? (
        <InlineMessage tone={message.tone} role="status">
          {message.text}
        </InlineMessage>
      ) : null}
    </section>
  );
}
