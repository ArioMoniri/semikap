/**
 * Evaluate › Product evaluation (#258, slice D1): load a department's case
 * list, its reference labels and the outputs of one or more products, and
 * see whether they cover the same exams.
 *
 * Before an analysis plan is locked this page shows data-integrity counts
 * only (strict review T2): rows, exams, patients, the reference's positive
 * and negative counts, missing outputs, duplicates and ids outside the case
 * list. It never shows a product's scores, calls, box counts or any outcome.
 *
 * Files are read on this device. Exam and patient ids are replaced by salted
 * pseudonyms at once; column headers and file names are shown here only and
 * never kept. Once the files are read, the analysis plan (StudyPlan, #258
 * P2) keeps their hashes and the same-exams report with the study in the
 * profile's store, so a reload keeps the study; once the plan is locked the
 * import steps are replaced by the locked study.
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  joinStudy,
  listRows,
  parseBoxes,
  parseCases,
  parseOutput,
  parseReference,
  roleTitle,
  studyDataFiles,
  type FileJoin,
  type ParsedBoxes,
  type ParsedCases,
  type ParsedOutput,
  type ParsedReference,
  type RefusedColumn,
  type StudyInput,
} from '../../lib/study/import';
import type { PhiKind } from '../../lib/benchmark/network-log';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { profileSalt } from '../../lib/workspace/profiles';
import { count } from '../../lib/ui/format';
import { Button } from '../ui/Button';
import { FilePicker } from '../ui/FilePicker';
import { Field, Input } from '../ui/Input';
import { InlineMessage } from '../ui/Panel';
import { Table, Td, Th, THead, Tr } from '../ui/Table';
import { StudyBlock } from './StudyBlock';
import { StudyPlan, type LiveImport } from './StudyPlan';
import { currentStudy } from '../../lib/plan/gate';
import type { Study } from '../../lib/plan/study';
import { studyStore } from '../../lib/state/study-store';

const TABLES = '.csv,.tsv,.txt,.xlsx';
const BOXES = '.csv,.tsv,.txt,.json,.geojson';

interface Picked {
  name: string;
  bytes: Uint8Array;
}

interface ProductSlot {
  key: number;
  name: string;
  version: string;
  output: Picked | null;
  boxes: Picked | null;
}

type Parsed<T> = { ok: T } | { error: string } | null;

const REASON: Record<RefusedColumn['reason'], string> = {
  'identifier-name':
    'its name reads as an identifier (name, record number, birth date, report text)',
  'identifier-values': 'its values look like identifiers',
  'free-text': 'its values are free text, not codes',
  'unique-values': 'almost every exam has its own value, as an identifier would',
};

const KIND: Record<PhiKind, string> = {
  mrn: 'record numbers',
  ssn: 'social security numbers',
  date: 'dates',
  'name-like': 'names',
  phone: 'phone numbers',
  email: 'e-mail addresses',
  nhs: 'NHS numbers',
  labelled: 'labelled identifiers',
};

async function pick(files: File[]): Promise<Picked | null> {
  const f = files[0];
  return f ? { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) } : null;
}

/** Parse one file whenever its inputs change; the result is null until a file is chosen. */
function useParsed<T>(
  file: Picked | null,
  parse: (f: Picked) => Promise<T>,
  deps: readonly unknown[]
): Parsed<T> {
  const [state, setState] = useState<Parsed<T>>(null);
  useEffect(() => {
    let live = true;
    if (!file) {
      setState(null);
      return;
    }
    parse(file).then(
      (ok) => live && setState({ ok }),
      (e: unknown) => live && setState({ error: (e as Error).message })
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, ...deps]);
  return state;
}

const Block = StudyBlock;

function FileState({ state }: { state: Parsed<unknown> }) {
  if (!state) return null;
  if ('error' in state) return <InlineMessage tone="danger">{state.error}</InlineMessage>;
  return (
    <InlineMessage tone="success" role="status">
      Read.
    </InlineMessage>
  );
}

/**
 * An optional box file: a button until the person asks for it, so the page
 * shows one control per step until there is data (control budget, UX rule 2).
 */
function OptionalBoxes({
  label,
  inputLabel,
  state,
  onPicked,
}: {
  /** The button's words, "Add reference boxes". */
  label: string;
  inputLabel: string;
  state: Parsed<unknown>;
  onPicked(p: Picked | null): void;
}) {
  const [open, setOpen] = useState(false);
  if (!open && !state) {
    return (
      <Button variant="ghost" size="xs" onClick={() => setOpen(true)}>
        <Plus /> {label}
      </Button>
    );
  }
  return (
    <div className="space-y-1">
      <FilePicker
        label="Boxes (optional: TAMIAS .csv or .json, COCO .json or GeoJSON)"
        inputLabel={inputLabel}
        help='Pixels. A TAMIAS file starts with its frame: "# frame units=px order=xywh". COCO and GeoJSON need none.'
        accept={BOXES}
        onFiles={(f) => void pick(f).then(onPicked)}
      />
      <FileState state={state} />
    </div>
  );
}

function ProductRow({
  slot,
  salt,
  index,
  onChange,
  onRemove,
  onParsed,
}: {
  slot: ProductSlot;
  salt: string;
  index: number;
  onChange(s: ProductSlot): void;
  onRemove: (() => void) | null;
  onParsed(key: number, v: { output: Parsed<ParsedOutput>; boxes: Parsed<ParsedBoxes> }): void;
}) {
  const output = useParsed(
    slot.output,
    (f) => parseOutput(f.name, f.bytes, salt, { name: slot.name, version: slot.version }),
    [salt, slot.name, slot.version]
  );
  const version = output && 'ok' in output ? output.ok.version : slot.version;
  const boxes = useParsed(
    slot.boxes,
    (f) => parseBoxes(f.name, f.bytes, salt, { name: slot.name, version }, 'output-boxes'),
    [salt, slot.name, version]
  );
  useEffect(() => onParsed(slot.key, { output, boxes }), [slot.key, output, boxes, onParsed]);
  return (
    <div
      className="space-y-3 rounded-sm border border-line bg-raised p-3"
      data-testid="study-product"
    >
      <div className="flex flex-wrap items-end gap-3">
        <Field label={`Product ${index + 1} name`} className="w-56">
          <Input
            value={slot.name}
            maxLength={60}
            onChange={(e) => onChange({ ...slot, name: e.target.value })}
          />
        </Field>
        <Field label="Version (optional)" className="w-40">
          <Input
            value={slot.version}
            maxLength={40}
            onChange={(e) => onChange({ ...slot, version: e.target.value })}
          />
        </Field>
        {onRemove && (
          <Button variant="ghost" size="xs" onClick={onRemove}>
            <Trash2 /> Remove this product
          </Button>
        )}
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-1">
          <FilePicker
            label="Exam-level outputs (.csv, .tsv or .xlsx)"
            inputLabel={`Outputs of product ${index + 1}`}
            help="A row per exam: the exam id and a score, a call (positive or negative), or both."
            accept={TABLES}
            onFiles={(f) => void pick(f).then((p) => onChange({ ...slot, output: p }))}
          />
          <FileState state={output} />
        </div>
        <div>
          <OptionalBoxes
            label={`Add boxes for product ${index + 1}`}
            inputLabel={`Boxes of product ${index + 1}`}
            state={boxes}
            onPicked={(p) => onChange({ ...slot, boxes: p })}
          />
        </div>
      </div>
    </div>
  );
}

function refusedText(f: FileJoin): string[] {
  return f.refused.map(
    (r) =>
      `Column ${r.column} ("${r.header}") was not imported: ${REASON[r.reason]}${r.kind ? ` (${KIND[r.kind]})` : ''}.`
  );
}

function rowsCell(rows: readonly number[]): ReactNode {
  return rows.length === 0 ? (
    '0'
  ) : (
    <span title={`Rows ${listRows(rows, 50)}`}>{`${rows.length} (rows ${listRows(rows, 4)})`}</span>
  );
}

function Report({ input, joined }: { input: StudyInput; joined: Joined }) {
  if ('error' in joined) return <InlineMessage tone="danger">{joined.error}</InlineMessage>;
  const r = joined.ok.report;
  const refused = r.files.flatMap((f) =>
    refusedText(f).map(
      (t) => `${f.product ? `${roleTitle(f.role)} of ${f.product}` : roleTitle(f.role)}: ${t}`
    )
  );
  const files = studyDataFiles(input);
  return (
    <div className="space-y-4" data-testid="same-exams-report">
      <InlineMessage role="note">
        Only data checks are shown here. No product result is computed or shown until an analysis
        plan is locked.
      </InlineMessage>
      <dl className="grid gap-x-6 gap-y-1 text-body-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted">Exams in the case list</dt>
        <dd className="text-fg tabular-nums">
          {count(r.exams, 'exam')}, {count(r.patients, 'patient')}
        </dd>
        <dt className="text-muted">Exams every product has</dt>
        <dd className="text-fg tabular-nums" data-testid="same-exams">
          {count(r.sameExams, 'exam')} of {r.exams}
          {r.sameExamsWithReference !== r.sameExams &&
            `, ${r.sameExamsWithReference} of them with a positive or negative reference`}
        </dd>
        <dt className="text-muted">Reference</dt>
        <dd className="text-fg tabular-nums">
          {r.reference.positive} positive, {r.reference.negative} negative, {r.reference.notKnown}{' '}
          not known, {r.reference.missing} with no reference row
        </dd>
      </dl>
      {r.noPatientColumn && (
        <InlineMessage tone="warning">
          The case list has no patient column, so each exam counts as its own patient.
        </InlineMessage>
      )}
      <Table aria-label="Outputs per product">
        <THead>
          <Tr>
            <Th>Product</Th>
            <Th>Version</Th>
            <Th numeric>Exams with no output</Th>
          </Tr>
        </THead>
        <tbody>
          {r.products.map((p) => (
            <Tr key={p.product}>
              <Td>{p.product}</Td>
              <Td>{p.version || '—'}</Td>
              <Td numeric>{p.noOutput}</Td>
            </Tr>
          ))}
        </tbody>
      </Table>
      <p className="text-body-sm text-muted">
        An exam with no output from a product stays in the study and counts as no output for that
        product.
      </p>
      <Table aria-label="Checks per file">
        <THead>
          <Tr>
            <Th>File</Th>
            <Th numeric>Rows</Th>
            <Th numeric>Duplicate ids refused</Th>
            <Th numeric>Ids not in the case list</Th>
            <Th numeric>Rows not read</Th>
          </Tr>
        </THead>
        <tbody>
          {r.files.map((f) => (
            <Tr key={`${f.role}:${f.product ?? ''}`}>
              <Td>{f.product ? `${roleTitle(f.role)} of ${f.product}` : roleTitle(f.role)}</Td>
              <Td numeric>{f.rows ?? '—'}</Td>
              <Td numeric>{f.duplicates.exams === 0 ? '0' : rowsCell(f.duplicates.rows)}</Td>
              <Td numeric>{f.role === 'cases' ? '—' : rowsCell(f.notInCaseList)}</Td>
              <Td numeric>{rowsCell([...f.unreadable, ...f.blankIds].sort((a, b) => a - b))}</Td>
            </Tr>
          ))}
        </tbody>
      </Table>
      {(refused.length > 0 || r.idWarnings.length > 0) && (
        <div className="space-y-1" data-testid="identifier-scan">
          <h3 className="text-body font-medium text-fg">Identifier check</h3>
          {r.idWarnings.map((w) => (
            <InlineMessage key={`${w.column}:${w.kind}`} tone="warning">
              {`${count(w.count, w.column === 'exam' ? 'exam id' : 'patient id')} ${w.count === 1 ? 'looks' : 'look'} like ${KIND[w.kind]}. They were replaced by pseudonyms; check the export these files came from is pseudonymised.`}
            </InlineMessage>
          ))}
          {refused.map((t) => (
            <InlineMessage key={t}>{t}</InlineMessage>
          ))}
        </div>
      )}
      {r.blocking.length > 0 && (
        <div className="space-y-1" data-testid="study-blocking">
          <h3 className="text-body font-medium text-fg">Fix before a plan can be locked</h3>
          {r.blocking.map((t) => (
            <InlineMessage key={t} tone="danger" role="note">
              {t}
            </InlineMessage>
          ))}
        </div>
      )}
      {r.warnings.length > 0 && (
        <div className="space-y-1" data-testid="study-warnings">
          <h3 className="text-body font-medium text-fg">Counted, not blocking</h3>
          {r.warnings.map((t) => (
            <InlineMessage key={t} tone="warning">
              {t}
            </InlineMessage>
          ))}
        </div>
      )}
      <details className="rounded-sm border border-line">
        <summary className="cursor-pointer px-3 py-2 text-body-sm text-fg">
          File fingerprints (SHA-256)
        </summary>
        <div className="space-y-2 border-t border-line p-3">
          <p className="text-body-sm text-muted">
            The bytes hash is what sha256sum gives for the file. The content hash ignores row order,
            line endings and number spelling. Both go into the plan's data fingerprint.
          </p>
          <Table aria-label="File fingerprints">
            <THead>
              <Tr>
                <Th>File</Th>
                <Th>Bytes</Th>
                <Th>Content</Th>
              </Tr>
            </THead>
            <tbody>
              {files.map((f) => (
                <Tr key={`${f.role}:${f.product ?? ''}`}>
                  <Td>{f.product ? `${roleTitle(f.role)} of ${f.product}` : roleTitle(f.role)}</Td>
                  <Td className="break-all font-mono text-caption">{f.bytesSha256}</Td>
                  <Td className="break-all font-mono text-caption">{f.contentSha256}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </div>
      </details>
    </div>
  );
}

type Joined = { ok: ReturnType<typeof joinStudy> } | { error: string };

let nextKey = 1;
const slot = (i: number): ProductSlot => ({
  key: nextKey++,
  name: `Product ${String.fromCharCode(65 + (i % 26))}`,
  version: '',
  output: null,
  boxes: null,
});

export function StudyImportPage() {
  const profileId = useBenchmarkStore((s) => s.currentProfileId) ?? 'default';
  const salt = profileSalt(profileId);
  // The profile's current study, from the study store (null until read, or when there is none).
  const [study, setStudy] = useState<Study | null>(null);
  const [storeError, setStoreError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setStudy(null);
    studyStore()
      .list(profileId)
      .then(
        (all) => alive && setStudy(currentStudy(all)),
        (e: unknown) => alive && setStoreError((e as Error).message)
      );
    return () => {
      alive = false;
    };
  }, [profileId]);
  const [casesFile, setCasesFile] = useState<Picked | null>(null);
  const [refFile, setRefFile] = useState<Picked | null>(null);
  const [refBoxesFile, setRefBoxesFile] = useState<Picked | null>(null);
  const [slots, setSlots] = useState<ProductSlot[]>(() => [slot(0)]);
  const [parsedProducts, setParsedProducts] = useState<
    Record<number, { output: Parsed<ParsedOutput>; boxes: Parsed<ParsedBoxes> }>
  >({});

  const cases = useParsed<ParsedCases>(casesFile, (f) => parseCases(f.name, f.bytes, salt), [salt]);
  const reference = useParsed<ParsedReference>(
    refFile,
    (f) => parseReference(f.name, f.bytes, salt),
    [salt]
  );
  const referenceBoxes = useParsed<ParsedBoxes>(
    refBoxesFile,
    (f) => parseBoxes(f.name, f.bytes, salt, { name: 'reference' }, 'reference-boxes'),
    [salt]
  );

  // Each step opens once the file before it is read (control budget, UX rule 2).
  const casesRead = !!cases && 'ok' in cases;
  const referenceRead = casesRead && !!reference && 'ok' in reference;

  const onParsed = useMemo(
    () => (key: number, v: { output: Parsed<ParsedOutput>; boxes: Parsed<ParsedBoxes> }) =>
      setParsedProducts((p) => ({ ...p, [key]: v })),
    []
  );

  const input: StudyInput | null = useMemo(() => {
    if (!cases || !('ok' in cases) || !reference || !('ok' in reference)) return null;
    const products = slots.flatMap((s) => {
      const p = parsedProducts[s.key];
      if (!p?.output || !('ok' in p.output)) return [];
      return [
        { output: p.output.ok, ...(p.boxes && 'ok' in p.boxes ? { boxes: p.boxes.ok } : {}) },
      ];
    });
    if (products.length === 0) return null;
    return {
      cases: cases.ok,
      reference: reference.ok,
      products,
      ...(referenceBoxes && 'ok' in referenceBoxes ? { referenceBoxes: referenceBoxes.ok } : {}),
    };
  }, [cases, reference, referenceBoxes, slots, parsedProducts]);

  const joined: Joined | null = useMemo(() => {
    if (!input) return null;
    try {
      return { ok: joinStudy(input) };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }, [input]);
  const live: LiveImport | null = useMemo(
    () => (input && joined && 'ok' in joined ? { files: studyDataFiles(input), report: joined.ok.report, units: joined.ok.units } : null),
    [input, joined]
  );

  const plan = <StudyPlan profileId={profileId} study={study} live={live} onStudy={setStudy} />;
  if (storeError) return <InlineMessage tone="danger">{storeError}</InlineMessage>;
  // Once the plan is locked the data are fixed: the locked study replaces the import steps.
  // A pathology draft loads its slide tables with the plan, so these radiology steps are not shown.
  if (study && (study.versions.length > 0 || study.draft?.domain === 'pathology')) return <div className="space-y-4">{plan}</div>;

  return (
    <div className="space-y-4">
      <Block
        title="Cases"
        description="A row per exam: exam id, patient id and coded fields such as site, scanner and care setting."
      >
        <FilePicker
          label="Case list (.csv, .tsv or .xlsx)"
          accept={TABLES}
          testId="study-cases"
          onFiles={(f) => void pick(f).then(setCasesFile)}
        />
        <FileState state={cases} />
        {!casesRead && (
          <p className="text-body-sm text-muted">
            Next come the reference labels, then each product's outputs.
          </p>
        )}
      </Block>
      {casesRead && (
        <Block
          title="Reference"
          description="A row per exam: the exam id and the label (positive, negative, or empty when not known)."
        >
          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-1">
              <FilePicker
                label="Reference labels (.csv, .tsv or .xlsx)"
                accept={TABLES}
                testId="study-reference"
                onFiles={(f) => void pick(f).then(setRefFile)}
              />
              <FileState state={reference} />
            </div>
            <div>
              <OptionalBoxes
                label="Add reference boxes"
                inputLabel="Reference boxes"
                state={referenceBoxes}
                onPicked={setRefBoxesFile}
              />
            </div>
          </div>
        </Block>
      )}
      {referenceRead && (
        <>
          <Block
            title="Products"
            description="The outputs of each product under test, one file per product version."
          >
            {slots.map((s, i) => (
              <ProductRow
                key={s.key}
                slot={s}
                index={i}
                salt={salt}
                onParsed={onParsed}
                onChange={(next) => setSlots((all) => all.map((x) => (x.key === s.key ? next : x)))}
                onRemove={
                  slots.length > 1
                    ? () => setSlots((all) => all.filter((x) => x.key !== s.key))
                    : null
                }
              />
            ))}
            <Button size="xs" onClick={() => setSlots((all) => [...all, slot(all.length)])}>
              <Plus /> Add a product
            </Button>
          </Block>
          <Block
            title="Same exams"
            description="Which exams every product has, before any result is computed."
          >
            {input && joined ? (
              <Report input={input} joined={joined} />
            ) : (
              <p className="text-body-sm text-muted">
                Load at least one product's outputs to see the checks.
              </p>
            )}
          </Block>
        </>
      )}
      {plan}
    </div>
  );
}
