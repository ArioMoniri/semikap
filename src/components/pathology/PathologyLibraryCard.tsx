import { useEffect, useRef, useState } from 'react';
import { BookmarkPlus } from 'lucide-react';
import { Button } from '../ui/Button';
import { Select } from '../ui/Input';
import type { PickedSlide, SlideMetadata } from '../../types';
import type { ModelResult } from './PathologyShell';
import { addSlide, recordScore, runScore, setStatus, STATUS_LABELS, WORKLIST_STATUSES, type WorklistStatus } from '../../lib/pathology/library/library';
import { useExpectedSlide, useSlideLibrary } from '../../lib/pathology/library/useSlideLibrary';
import { neutralSlideName } from '../../lib/pathology/neutral-name';

const now = () => new Date().toISOString();

/**
 * The open slide in the slide library (#377): add it, set its worklist
 * status, and, once it is in the library, keep each model run's score on it
 * for ordering by priority. When the slide was chosen in the library, says
 * whether the file opened is that slide (by SHA-256).
 */
export function PathologyLibraryCard({
  slide,
  meta,
  mpp,
  slideHash,
  result,
}: {
  slide: PickedSlide | null;
  meta: SlideMetadata | null;
  mpp: { x: number } | null;
  slideHash: Promise<string> | null;
  result: ModelResult | null;
}) {
  const { slides, update } = useSlideLibrary();
  const expected = useExpectedSlide((s) => s.expected);
  const [sha256, setSha] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSha(null);
    if (!slideHash) return;
    let live = true;
    slideHash.then((h) => live && setSha(h)).catch(() => {});
    return () => {
      live = false;
    };
  }, [slideHash]);

  const entry = sha256 ? slides?.find((s) => s.sha256 === sha256) ?? null : null;

  // Each finished run on a slide in the library records its score once.
  const recorded = useRef<ModelResult | null>(null);
  useEffect(() => {
    if (!result || !entry || recorded.current === result) return;
    recorded.current = result;
    const s = runScore(result.output);
    if (!s) return;
    const { manifest } = result.model;
    void update((l) => recordScore(l, entry.sha256, { model: { name: manifest.name, version: manifest.version, sha256: result.model.hash }, ...s }, now())).catch(() => {});
  }, [result, entry, update]);

  if (!slide) return null;
  const check = expected && sha256 ? (expected.sha256 === sha256 ? 'match' : 'mismatch') : null;

  return (
    <div className="space-y-1.5" data-testid="pathology-library-card">
      {check ? (
        <p role={check === 'mismatch' ? 'alert' : 'status'} className={`text-caption ${check === 'mismatch' ? 'text-danger' : 'text-muted'}`} data-testid="library-slide-check">
          {check === 'match'
            ? `This is ${expected!.name} from the slide library.`
            : `This file is not ${expected!.name}, the slide chosen in the library: its SHA-256 differs.`}
        </p>
      ) : null}
      {!sha256 ? (
        <p className="text-caption text-muted">Working out the slide's SHA-256…</p>
      ) : entry ? (
        <div className="flex items-center gap-2">
          <span className="text-caption text-muted">In the slide library as {entry.name}</span>
          <Select
            aria-label="Worklist status"
            value={entry.status}
            onChange={(e) => {
              const v = e.target.value as WorklistStatus;
              void update((l) => setStatus(l, entry.sha256, v, now()));
            }}
          >
            {WORKLIST_STATUSES.map((v) => (
              <option key={v} value={v}>
                {STATUS_LABELS[v]}
              </option>
            ))}
          </Select>
        </div>
      ) : (
        <Button
          variant="outline"
          size="sm"
          className="w-full justify-start gap-2"
          onClick={() => {
            setError(null);
            void update((l) => addSlide(l, { sha256, format: slide.format, bytes: slide.bytes.byteLength, width: meta?.width ?? null, height: meta?.height ?? null, mpp: mpp?.x ?? null }, now()))
              .catch((e: unknown) => setError(e instanceof Error ? e.message : 'The slide could not be added.'));
          }}
        >
          <BookmarkPlus /> Add to slide library as {neutralSlideName(sha256)}
        </Button>
      )}
      {error ? <p className="text-caption text-danger">{error}</p> : null}
    </div>
  );
}
