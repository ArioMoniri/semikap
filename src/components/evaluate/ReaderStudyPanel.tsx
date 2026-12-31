/**
 * Evaluate › Reader study (#376): a pathology reader study on this device.
 * Design (slides by SHA-256, the question, readers as labels, the washout,
 * the reference and AI reads), lock, then each reader reads their blinded
 * case list unaided and, after the washout, aided; then the results.
 * Nothing names a reader or a slide file.
 */

import { useCallback, useEffect, useState } from 'react';
import { Lock, Play, Plus } from 'lucide-react';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { pickFiles } from '../../lib/fs/filesystem';
import { slideFromFiles } from '../../lib/pathology/slide-files';
import { sha256Streamed } from '../../lib/pathology/sha256';
import { neutralSlideName } from '../../lib/pathology/neutral-name';
import { studyStore } from '../../lib/state/study-store';
import { headVersion } from '../../lib/plan/study';
import {
  canRead,
  caseView,
  lockDesign,
  newDesign,
  nextCase,
  recordRead,
  verifyDesign,
  type Question,
  type ReadValue,
  type Session,
} from '../../lib/pathology/reader-study/design';
import { analyseReaderStudy } from '../../lib/pathology/reader-study/analysis';
import { listReaderStudies, READER_STUDY_EVENT, updateReaderStudy, type KeptReaderStudy } from '../../lib/pathology/reader-study/store';
import { Button } from '../ui/Button';
import { Field, Input, Select } from '../ui/Input';
import { InlineMessage } from '../ui/Panel';
import { Table, THead, Td, Th, Tr } from '../ui/Table';
import { ReaderStudyResults } from './ReaderStudyResults';

const now = () => new Date().toISOString();
const errText = (e: unknown) => (e instanceof Error ? e.message : 'That did not work.');

function useReaderStudies(profileId: string | null) {
  const [list, setList] = useState<KeptReaderStudy[]>([]);
  useEffect(() => {
    if (!profileId) return;
    let live = true;
    const load = () => void listReaderStudies(profileId).then((l) => live && setList(l));
    load();
    const on = (e: Event) => (e as CustomEvent<string>).detail === profileId && load();
    globalThis.addEventListener(READER_STUDY_EVENT, on);
    return () => {
      live = false;
      globalThis.removeEventListener(READER_STUDY_EVENT, on);
    };
  }, [profileId]);
  return list;
}

export function ReaderStudyPanel() {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const studies = useReaderStudies(profileId);
  const [current, setCurrent] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const study = studies.find((s) => s.design.id === current) ?? studies.at(-1) ?? null;

  if (!profileId) return <p className="text-body text-muted">Open a profile first.</p>;
  return (
    <div className="space-y-4" data-testid="reader-study">
      <div className="flex flex-wrap items-end gap-2">
        {studies.length ? (
          <Field label="Reader study">
            <Select value={study?.design.id ?? ''} onChange={(e) => setCurrent(e.target.value)} className="w-auto">
              {studies.map((s) => (
                <option key={s.design.id} value={s.design.id}>
                  {s.design.title}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Button variant={studies.length ? 'outline' : 'primary'} onClick={() => setCreating(true)}>
          <Plus /> New reader study
        </Button>
      </div>
      {creating ? (
        <DesignForm
          profileId={profileId}
          onDone={(id) => {
            setCreating(false);
            if (id) setCurrent(id);
          }}
        />
      ) : study ? (
        <StudyView profileId={profileId} study={study} />
      ) : (
        <p className="text-body text-muted">
          A reader study has each reader read the same slides twice: unaided, then, after a washout, with the AI's read shown. Readers are labelled, never named; slides are kept by their SHA-256.
        </p>
      )}
    </div>
  );
}

interface SlideRow {
  sha256: string;
  reference: string;
  ai: string;
}

function DesignForm({ profileId, onDone }: { profileId: string; onDone(id: string | null): void }) {
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<'categorical' | 'numeric'>('categorical');
  const [categories, setCategories] = useState('yes, no');
  const [positive, setPositive] = useState('yes');
  const [scale, setScale] = useState({ min: '0', max: '100', unit: '%', cutoff: '' });
  const [readers, setReaders] = useState('2');
  const [washout, setWashout] = useState('14');
  const [aiName, setAiName] = useState('');
  const [plan, setPlan] = useState('');
  const [plans, setPlans] = useState<{ id: string; label: string; lock: string }[]>([]);
  const [slides, setSlides] = useState<SlideRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const cats = categories.split(',').map((c) => c.trim()).filter(Boolean);

  useEffect(() => {
    void studyStore()
      .list(profileId)
      .then((l) =>
        setPlans(
          l.flatMap((s) => {
            const h = headVersion(s);
            return h ? [{ id: s.id, label: `${s.versions.length > 1 ? `version ${s.versions.length}, ` : ''}lock ${h.lockSha256.slice(0, 12)}`, lock: h.lockSha256 }] : [];
          })
        )
      )
      .catch(() => setPlans([]));
  }, [profileId]);

  async function addSlide() {
    setError(null);
    const picked = await pickFiles({}, { anyFile: true });
    if (!picked.length) return;
    try {
      const slide = slideFromFiles(picked);
      if (!slide) return;
      const sha256 = await sha256Streamed(slide.bytes);
      setSlides((s) => (s.some((x) => x.sha256 === sha256) ? s : [...s, { sha256, reference: '', ai: '' }]));
    } catch (e) {
      setError(errText(e));
    }
  }

  async function create() {
    setError(null);
    try {
      const question: Question =
        kind === 'categorical'
          ? { kind, categories: cats, positive }
          : { kind, min: Number(scale.min), max: Number(scale.max), unit: scale.unit.trim(), cutoff: scale.cutoff.trim() === '' ? null : Number(scale.cutoff) };
      const value = (v: string): ReadValue | null => (v.trim() === '' ? null : kind === 'numeric' ? Number(v) : v);
      const d = newDesign(
        {
          title,
          question,
          slides: slides.map((s) => ({ sha256: s.sha256, reference: value(s.reference), ai: value(s.ai) })),
          readers: Number(readers),
          washoutDays: Number(washout),
          aiName,
          planLockSha256: plan || null,
        },
        now()
      );
      await updateReaderStudy(profileId, d.id, () => ({ design: d, reads: [] }));
      onDone(d.id);
    } catch (e) {
      setError(errText(e));
    }
  }

  const valueInput = (v: string, set: (v: string) => void, label: string) =>
    kind === 'categorical' ? (
      <Select aria-label={label} value={v} onChange={(e) => set(e.target.value)} className="w-auto">
        <option value="">None</option>
        {cats.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </Select>
    ) : (
      <Input aria-label={label} inputMode="decimal" value={v} onChange={(e) => set(e.target.value)} className="w-24" />
    );

  return (
    <div className="space-y-3 rounded-sm border border-line p-3" data-testid="reader-study-form">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Title">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Tumour present" />
        </Field>
        <Field label="Question">
          <Select value={kind} onChange={(e) => setKind(e.target.value as 'categorical' | 'numeric')}>
            <option value="categorical">Categories</option>
            <option value="numeric">A number on a scale</option>
          </Select>
        </Field>
        {kind === 'categorical' ? (
          <>
            <Field label="Categories" help="Separated by commas">
              <Input value={categories} onChange={(e) => setCategories(e.target.value)} />
            </Field>
            <Field label="Positive category">
              <Select value={positive} onChange={(e) => setPositive(e.target.value)}>
                {cats.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
            </Field>
          </>
        ) : (
          <>
            <Field label="Scale (minimum, maximum, unit)">
              <span className="flex gap-1.5">
                <Input aria-label="Minimum" value={scale.min} onChange={(e) => setScale({ ...scale, min: e.target.value })} className="w-20" />
                <Input aria-label="Maximum" value={scale.max} onChange={(e) => setScale({ ...scale, max: e.target.value })} className="w-20" />
                <Input aria-label="Unit" value={scale.unit} onChange={(e) => setScale({ ...scale, unit: e.target.value })} className="w-20" />
              </span>
            </Field>
            <Field label="Cut-off for positive" help="Reads at or above it are positive; blank for none">
              <Input value={scale.cutoff} onChange={(e) => setScale({ ...scale, cutoff: e.target.value })} />
            </Field>
          </>
        )}
        <Field label="Readers">
          <Input inputMode="numeric" value={readers} onChange={(e) => setReaders(e.target.value)} />
        </Field>
        <Field label="Washout (days)">
          <Input inputMode="numeric" value={washout} onChange={(e) => setWashout(e.target.value)} />
        </Field>
        <Field label="AI shown in the aided session" help="Its name and version">
          <Input value={aiName} onChange={(e) => setAiName(e.target.value)} />
        </Field>
        <Field label="Locked analysis plan">
          <Select value={plan} onChange={(e) => setPlan(e.target.value)}>
            <option value="">None</option>
            {plans.map((p) => (
              <option key={p.id} value={p.lock}>
                {p.label}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <span className="text-body-sm text-muted">Slides, with the reference read and the AI's read</span>
          <Button size="sm" variant="outline" onClick={() => void addSlide()}>
            <Plus /> Add a slide…
          </Button>
        </div>
        {slides.length ? (
          <Table aria-label="Study slides">
            <THead>
              <Tr>
                <Th>Case</Th>
                <Th>Slide</Th>
                <Th>Reference</Th>
                <Th>AI read</Th>
              </Tr>
            </THead>
            <tbody>
              {slides.map((s, i) => (
                <Tr key={s.sha256}>
                  <Td>Case {i + 1}</Td>
                  <Td className="font-mono text-body-sm">{neutralSlideName(s.sha256)}</Td>
                  <Td>{valueInput(s.reference, (v) => setSlides((l) => l.map((x, j) => (j === i ? { ...x, reference: v } : x))), `Reference for case ${i + 1}`)}</Td>
                  <Td>{valueInput(s.ai, (v) => setSlides((l) => l.map((x, j) => (j === i ? { ...x, ai: v } : x))), `AI read for case ${i + 1}`)}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        ) : null}
      </div>
      {error ? <InlineMessage tone="danger">{error}</InlineMessage> : null}
      <div className="flex gap-2">
        <Button variant="primary" onClick={() => void create()}>
          Save design
        </Button>
        <Button variant="ghost" onClick={() => onDone(null)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function StudyView({ profileId, study }: { profileId: string; study: KeptReaderStudy }) {
  const { design, reads } = study;
  const [error, setError] = useState<string | null>(null);
  const [intact, setIntact] = useState<boolean | null>(null);
  useEffect(() => {
    void verifyDesign(design).then(setIntact);
  }, [design]);

  async function lock() {
    const locked = await lockDesign(design, now());
    await updateReaderStudy(profileId, design.id, (s) => (s && !s.design.lock ? { ...s, design: locked } : s));
  }

  return (
    <div className="space-y-4">
      <div className="space-y-1 text-body-sm">
        <div>
          {design.cases.length} slides, {design.readers.length} readers, washout {design.washoutDays} days. AI shown: {design.aiName}.
        </div>
        {design.planLockSha256 ? <div className="font-mono text-caption text-muted">Plan lock {design.planLockSha256}</div> : null}
        {design.lock ? (
          <div className="font-mono text-caption text-muted" data-testid="reader-study-lock">
            Design lock {design.lock.sha256} {intact === false ? '(does not match the design)' : ''}
          </div>
        ) : (
          <Button variant="primary" size="sm" onClick={() => void lock().catch((e: unknown) => setError(errText(e)))}>
            <Lock /> Lock the design
          </Button>
        )}
      </div>
      {error ? <InlineMessage tone="danger">{error}</InlineMessage> : null}
      {design.lock ? <ReadingDesk profileId={profileId} study={study} /> : <p className="text-body-sm text-muted">Lock the design before the first read. It cannot change afterwards.</p>}
      {design.lock && reads.length ? <ReaderStudyResults design={design} results={analyseReaderStudy(design, reads)} /> : null}
    </div>
  );
}

function ReadingDesk({ profileId, study }: { profileId: string; study: KeptReaderStudy }) {
  const { design, reads } = study;
  const [reader, setReader] = useState(design.readers[0]!);
  const [open, setOpen] = useState<{ caseId: string; session: Session; openedAt: string } | null>(null);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const t = now();
  const session: Session = canRead(design, reads, reader, 1, t).ok ? 1 : 2;
  const gate = canRead(design, reads, reader, session, t);
  const view = open ? caseView(design, open.caseId, open.session) : null;
  const done = reads.filter((r) => r.reader === reader && r.session === session).length;

  const start = useCallback(() => {
    const id = nextCase(design, reads, reader, session);
    if (id) setOpen({ caseId: id, session, openedAt: now() });
    setValue('');
    setError(null);
  }, [design, reads, reader, session]);

  async function record() {
    if (!open) return;
    try {
      const rec = { reader, session: open.session, caseId: open.caseId, value: value as ReadValue, openedAt: open.openedAt, recordedAt: now() };
      await updateReaderStudy(profileId, design.id, (s) => (s ? { ...s, reads: recordRead(s.design, s.reads, rec) } : s));
      setOpen(null);
    } catch (e) {
      setError(errText(e));
    }
  }

  return (
    <div className="space-y-2 rounded-sm border border-line p-3" data-testid="reading-desk">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Reader">
          <Select
            value={reader}
            onChange={(e) => {
              setReader(e.target.value);
              setOpen(null);
            }}
            className="w-auto"
          >
            {design.readers.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </Select>
        </Field>
        <span className="pb-1.5 text-body-sm text-muted" data-testid="reader-progress">
          Session {session} ({session === 1 ? 'unaided' : 'aided'}): {done} of {design.cases.length} read
        </span>
      </div>
      {!open ? (
        gate.ok ? (
          <Button variant="primary" size="sm" onClick={start}>
            <Play /> Start the next case
          </Button>
        ) : (
          <p className="text-body-sm text-muted" data-testid="reader-gate">
            {gate.reason}
          </p>
        )
      ) : (
        <div className="space-y-2" data-testid="reader-case">
          <div className="text-body">
            <strong>{view!.id}</strong>: open <span className="font-mono">{neutralSlideName(view!.slide)}</span> in Pathology. The time runs from Start to Record.
          </div>
          {view!.ai !== null ? (
            <div className="text-body-sm" data-testid="reader-ai">
              {design.aiName} read: <strong>{String(view!.ai)}</strong>
            </div>
          ) : null}
          <div className="flex items-end gap-2">
            {design.question.kind === 'categorical' ? (
              <Field label="Your read">
                <Select value={value} onChange={(e) => setValue(e.target.value)} className="w-auto">
                  <option value="">Choose</option>
                  {design.question.categories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : (
              <Field label={`Your read (${design.question.min} to ${design.question.max} ${design.question.unit})`}>
                <Input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} className="w-28" />
              </Field>
            )}
            <Button variant="primary" size="sm" onClick={() => void record()}>
              Record read
            </Button>
          </div>
          {error ? <InlineMessage tone="danger">{error}</InlineMessage> : null}
        </div>
      )}
    </div>
  );
}
