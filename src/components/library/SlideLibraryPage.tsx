/**
 * Library › Pathology slides (#377): the profile's slide library. One row per
 * slide, by its neutral name; study, tags, worklist status and a model's
 * score; search, filters and ordering by a chosen model's score. Slides are
 * added from Pathology (the Open step); scores come from runs there or from
 * an exported result JSON. "Open in Pathology" asks for the file and checks it
 * by SHA-256. Nothing names a file or a patient.
 */

import { useId, useMemo, useState } from 'react';
import { FileJson, FolderOpen, Trash2 } from 'lucide-react';
import {
  addTag,
  filterSlides,
  orderSlides,
  recordScore,
  removeSlide,
  removeTag,
  SCORE_RULE_LABELS,
  scoredModels,
  scoreFromResultJson,
  setStatus,
  setStudy,
  STATUS_LABELS,
  studiesOf,
  tagsOf,
  WORKLIST_STATUSES,
  type LibraryOrder,
  type LibrarySlide,
  type WorklistStatus,
} from '../../lib/pathology/library/library';
import { useExpectedSlide, useSlideLibrary } from '../../lib/pathology/library/useSlideLibrary';
import { pickFiles } from '../../lib/fs/filesystem';
import type { NavTarget } from '../../lib/ui/commands';
import { cn } from '../../lib/ui/cn';
import { count, formatBytes, formatDate } from '../../lib/ui/format';
import { NARROW_CONTENT } from '../../lib/ui/narrow';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { Input, SearchInput, Select } from '../ui/Input';
import { InlineMessage, PageHeader } from '../ui/Panel';
import { Table, THead, Td, Th, Tr } from '../ui/Table';
import { Tag } from '../ui/Tag';

const now = () => new Date().toISOString();
const FORMAT_LABEL: Record<string, string> = { 'ome-tiff': 'OME-TIFF', svs: 'SVS', ndpi: 'NDPI', scn: 'SCN', mrxs: 'MRXS', czi: 'CZI', jp2: 'JPEG 2000', dicom: 'DICOM', tiff: 'TIFF', png: 'PNG', jpeg: 'JPEG' };

export function SlideLibraryPage({ onGo }: { onGo(to: NavTarget): void }) {
  const titleId = useId();
  const { slides, update } = useSlideLibrary();
  const expect = useExpectedSlide((s) => s.expect);
  const [query, setQuery] = useState('');
  const [study, setStudyFilter] = useState('');
  const [tag, setTag] = useState('');
  const [status, setStatusFilter] = useState<WorklistStatus | ''>('');
  const [order, setOrder] = useState('added');
  const [message, setMessage] = useState<{ tone: 'neutral' | 'danger'; text: string } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);

  const list = slides ?? [];
  const models = scoredModels(list);
  const orderBy: LibraryOrder = order.startsWith('score:') ? { by: 'score', model: order.slice(6) } : (({ by: order }) as LibraryOrder);
  const scoreKey = orderBy.by === 'score' ? orderBy.model : models[0]?.key ?? null;
  const rows = useMemo(
    () => orderSlides(filterSlides(list, { query, study: study || null, tag: tag || null, status: status || null }), orderBy),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [list, query, study, tag, status, order]
  );

  const act = (fn: (l: LibrarySlide[]) => LibrarySlide[]) =>
    update(fn).catch((e: unknown) => setMessage({ tone: 'danger', text: e instanceof Error ? e.message : 'The library could not be changed.' }));

  async function importScores() {
    setMessage(null);
    const files = await pickFiles({ 'application/json': ['.json'] });
    let added = 0;
    let skipped = 0;
    for (const f of files) {
      try {
        const s = scoreFromResultJson(JSON.parse(new TextDecoder().decode(f.bytes)));
        if (!s || !list.some((x) => x.sha256 === s.sha256)) {
          skipped += 1;
          continue;
        }
        await update((l) => recordScore(l, s.sha256, s, now()));
        added += 1;
      } catch {
        skipped += 1;
      }
    }
    if (files.length)
      setMessage({
        tone: skipped && !added ? 'danger' : 'neutral',
        text: `${count(added, 'score')} recorded${skipped ? `; ${count(skipped, 'file')} skipped (not a result JSON with a score for a slide in the library)` : ''}.`,
      });
  }

  function open(s: LibrarySlide) {
    expect({ sha256: s.sha256, name: s.name });
    onGo({ view: 'pathology', panel: 'open' });
  }

  const empty = slides !== null && list.length === 0;
  return (
    <div className={cn('min-h-0 min-w-0 flex-1 overflow-y-auto bg-canvas', NARROW_CONTENT)}>
      <div role="region" aria-labelledby={titleId} className="max-w-page px-6 py-5" data-testid="slide-library">
        <PageHeader
          titleId={titleId}
          title="Pathology slides"
          description="Slides on this device by their neutral names, in studies, with a worklist status, tags and model scores for ordering."
          actions={
            !empty && (
              <Button variant="outline" onClick={() => void importScores()}>
                <FileJson /> Import result JSON…
              </Button>
            )
          }
        />
        {message ? (
          <InlineMessage tone={message.tone} className="mb-3">
            {message.text}
          </InlineMessage>
        ) : null}
        {empty ? (
          <div className="border-t border-line">
            <EmptyState title="No slides yet">
              Open a slide in Pathology and choose Add to slide library. The library keeps its SHA-256 and a neutral name, never the file name.
            </EmptyState>
          </div>
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-end gap-2">
              <SearchInput aria-label="Search slides" placeholder="Search name, study or tag" value={query} onChange={(e) => setQuery(e.target.value)} className="w-56" />
              <Select aria-label="Filter by study" className="w-auto" value={study} onChange={(e) => setStudyFilter(e.target.value)}>
                <option value="">All studies</option>
                {studiesOf(list).map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </Select>
              <Select aria-label="Filter by tag" className="w-auto" value={tag} onChange={(e) => setTag(e.target.value)}>
                <option value="">All tags</option>
                {tagsOf(list).map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </Select>
              <Select aria-label="Filter by status" className="w-auto" value={status} onChange={(e) => setStatusFilter(e.target.value as WorklistStatus | '')}>
                <option value="">All statuses</option>
                {WORKLIST_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABELS[s]}
                  </option>
                ))}
              </Select>
              <Select aria-label="Order" className="w-auto" value={order} onChange={(e) => setOrder(e.target.value)}>
                <option value="added">Order: when added</option>
                <option value="name">Order: name</option>
                <option value="status">Order: status</option>
                {models.map((m) => (
                  <option key={m.key} value={`score:${m.key}`}>
                    Priority: {m.model.name} {m.model.version} score
                  </option>
                ))}
              </Select>
            </div>
            <Table aria-label="Slides">
              <THead>
                <Tr>
                  <Th>Slide</Th>
                  <Th>Study</Th>
                  <Th>Tags</Th>
                  <Th>Status</Th>
                  <Th numeric>Score</Th>
                  <Th>Format</Th>
                  <Th numeric>Size</Th>
                  <Th>
                    <span className="sr-only">Actions</span>
                  </Th>
                </Tr>
              </THead>
              <tbody>
                {rows.map((s) => {
                  const score = scoreKey ? s.scores.find((x) => x.key === scoreKey) : undefined;
                  return (
                    <Tr key={s.sha256} data-testid="slide-row" data-slide={s.name}>
                      <Td className="font-mono text-body-sm">
                        <button type="button" className="underline-offset-2 hover:underline" onClick={() => setEditing(editing === s.sha256 ? null : s.sha256)} aria-expanded={editing === s.sha256}>
                          {s.name}
                        </button>
                        {editing === s.sha256 ? <SlideEditor slide={s} act={act} /> : null}
                      </Td>
                      <Td>{s.study ?? <span className="text-subtle">None</span>}</Td>
                      <Td>
                        <span className="flex flex-wrap gap-1">
                          {s.tags.map((t) => (
                            <Tag key={t}>{t}</Tag>
                          ))}
                        </span>
                      </Td>
                      <Td>
                        <Select aria-label={`Status of ${s.name}`} value={s.status} onChange={(e) => {
                            const v = e.target.value as WorklistStatus; // read now: a controlled select is reset before the update runs
                            void act((l) => setStatus(l, s.sha256, v, now()));
                          }}
                        >
                          {WORKLIST_STATUSES.map((v) => (
                            <option key={v} value={v}>
                              {STATUS_LABELS[v]}
                            </option>
                          ))}
                        </Select>
                      </Td>
                      <Td numeric title={score ? `${SCORE_RULE_LABELS[score.rule]}, ${formatDate(score.at)}` : undefined} data-testid="slide-score">
                        {score ? score.value.toFixed(3) : <span className="text-subtle">None</span>}
                      </Td>
                      <Td>{FORMAT_LABEL[s.format] ?? s.format}</Td>
                      <Td numeric>{formatBytes(s.bytes)}</Td>
                      <Td>
                        <Button variant="ghost" size="sm" onClick={() => open(s)}>
                          <FolderOpen /> Open in Pathology
                        </Button>
                      </Td>
                    </Tr>
                  );
                })}
              </tbody>
            </Table>
            <p className="mt-2 text-caption text-muted">
              {count(rows.length, 'slide')} shown of {list.length}.{' '}
              {scoreKey ? `Score: ${models.find((m) => m.key === scoreKey)?.model.name ?? ''}, 0 to 1; slides without one are listed last when ordered by it.` : 'No model scores yet.'}
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function SlideEditor({ slide, act }: { slide: LibrarySlide; act(fn: (l: LibrarySlide[]) => LibrarySlide[]): Promise<unknown> }) {
  const [study, setStudyText] = useState(slide.study ?? '');
  const [tag, setTagText] = useState('');
  return (
    <div className="mt-2 space-y-2 font-sans" data-testid="slide-editor">
      <form
        className="flex items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          void act((l) => setStudy(l, slide.sha256, study, now()));
        }}
      >
        <Input aria-label="Study name" value={study} onChange={(e) => setStudyText(e.target.value)} placeholder="Study" className="w-40" />
        <Button size="sm" variant="outline" type="submit">
          Set study
        </Button>
      </form>
      <form
        className="flex items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          void act((l) => addTag(l, slide.sha256, tag, now())).then(() => setTagText(''));
        }}
      >
        <Input aria-label="New tag" value={tag} onChange={(e) => setTagText(e.target.value)} placeholder="Tag" className="w-40" />
        <Button size="sm" variant="outline" type="submit">
          Add tag
        </Button>
      </form>
      {slide.tags.length ? (
        <div className="flex flex-wrap gap-1">
          {slide.tags.map((t) => (
            <Button key={t} size="sm" variant="ghost" onClick={() => void act((l) => removeTag(l, slide.sha256, t, now()))} aria-label={`Remove tag ${t}`}>
              {t} ×
            </Button>
          ))}
        </div>
      ) : null}
      <Button size="sm" variant="ghost" onClick={() => void act((l) => removeSlide(l, slide.sha256))}>
        <Trash2 /> Remove from library
      </Button>
    </div>
  );
}
