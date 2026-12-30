import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Search, Loader2, Trash2, ChevronRight, RotateCw } from 'lucide-react';
import {
  searchStudies,
  listSeries,
  listCollections,
  parseStudyDate,
  pingProxy,
  seriesLabel,
  getCacheUsage,
  clearCache,
  type IdcCollection,
  type IdcStudy,
  type IdcSeries,
} from '../lib/idc/dicomweb';
import { count } from '../lib/ui/format';
import { useAppStore } from '../lib/state/store';
import { Button } from './ui/Button';
import { Field, Input, Select } from './ui/Input';
import { InlineMessage, Section } from './ui/Panel';
import { StatusDot } from './ui/Tag';
import { cn } from '../lib/ui/cn';
import { openIdcSeries } from '../lib/ohif/session';
import { useBenchmarkStore } from '../lib/state/benchmarkStore';
import { loadLastIdcStudy, reopenLastIdcStudy, type OpenStudyRef } from '../lib/state/profile-data';
import { isIdcProxyError } from '../lib/idc/proxy-errors';
import { NEVER_TRIED, recordResult, retryDue, type RetryState } from '../lib/idc/retry';

/**
 * IDC (Imaging Data Commons) browser panel.
 *
 * Searches the IDC index through the public IDC API and opens series from
 * the public IDC DICOMweb proxy (no auth, no Pyodide, no backend). Workflow:
 *   1. User picks filters (collection, patient ID, modality, date,
 *      description). The date is checked here (parseStudyDate) and
 *      explained under the field instead of failing on the server.
 *   2. searchStudies() queries the IDC index — returns up to 50 matching
 *      studies, each with its collection, modalities and series / image
 *      counts.
 *   3. User expands a study → listSeries() runs (one round-trip per click).
 *   4. User picks a series → it opens in the OHIF viewer through OHIF's
 *      `idc` DICOMweb data source (ohif/app-config.js), which streams the
 *      instances from the same proxy.
 *
 * Privacy model: searches go to the IDC API, images come from the IDC
 * public proxy. Both hosts are allowlisted in the strict CSP. We don't send any
 * cookies, identifiers, or telemetry — these are read-only public data
 * requests. The "no upload" promise of the app is preserved: nothing
 * the user picks/loads ever leaves the device, and IDC downloads are
 * one-way INTO the device.
 */
/**
 * The search form, its results and the series listed, for this page's
 * lifetime only (memory, never stored): they survive switching the data
 * source or the workspace, which unmount the panel.
 */
interface KeptSearch {
  collection: string;
  patientId: string;
  modality: string;
  studyDescription: string;
  studyDate: string;
  results: IdcStudy[];
  error: string | null;
  expanded: Set<string>;
  seriesByStudy: Record<string, IdcSeries[]>;
  collections: IdcCollection[] | null;
}
let kept: KeptSearch = {
  collection: '',
  patientId: '',
  modality: '',
  studyDescription: '',
  studyDate: '',
  results: [],
  error: null,
  expanded: new Set(),
  seriesByStudy: {},
  collections: null,
};

interface SearchOutcome {
  results: IdcStudy[];
  error: string | null;
}
/** The search on its way, if any (it outlives the panel). */
let pendingSearch: Promise<SearchOutcome> | null = null;
const NO_MATCH = 'No studies match these filters. Remove one, or widen the date range.';

export function IdcBrowser() {
  const pushError = useAppStore((s) => s.pushError);
  const [proxyOk, setProxyOk] = useState<boolean | null>(null);
  const [proxyChecking, setProxyChecking] = useState(false);
  /** Failures in a row and when, for the back-off before a search checks again. */
  const proxyRetry = useRef<RetryState>(NEVER_TRIED);
  const proxyInFlight = useRef(false);
  const setProxyResult = useCallback((ok: boolean) => {
    proxyRetry.current = recordResult(proxyRetry.current, ok, Date.now());
    setProxyOk(ok);
  }, []);
  const [cacheUsage, setCacheUsage] = useState<{ bytes: number; series: number }>({
    bytes: 0,
    series: 0,
  });

  // Filter state — kept simple. Power users can use the IDC web portal.
  const [collection, setCollection] = useState(kept.collection);
  // Stays null after a failed load, so the list can be asked for again.
  const [collections, setCollections] = useState<IdcCollection[] | null>(kept.collections);
  const [collectionsStatus, setCollectionsStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const collectionsRetry = useRef<RetryState>(NEVER_TRIED);
  const collectionsInFlight = useRef(false);
  const [patientId, setPatientId] = useState(kept.patientId);
  const [modality, setModality] = useState(kept.modality);
  const [studyDescription, setStudyDescription] = useState(kept.studyDescription);
  const [studyDate, setStudyDate] = useState(kept.studyDate);
  const dateError = useMemo(() => parseStudyDate(studyDate).error, [studyDate]);

  const [searching, setSearching] = useState(() => pendingSearch !== null);
  const [results, setResults] = useState<IdcStudy[]>(kept.results);
  const [error, setError] = useState<string | null>(kept.error);

  // Per-study expansion + series load. `expanded` is a Set keyed by
  // StudyInstanceUID so expanding multiple studies in parallel works.
  const [expanded, setExpanded] = useState<Set<string>>(kept.expanded);
  const [seriesByStudy, setSeriesByStudy] = useState<Record<string, IdcSeries[]>>(kept.seriesByStudy);
  // Kept for the session: switching the data source or the workspace unmounts this panel (#154).
  useEffect(() => {
    kept = { collection, patientId, modality, studyDescription, studyDate, results, error, expanded, seriesByStudy, collections };
  }, [collection, patientId, modality, studyDescription, studyDate, results, error, expanded, seriesByStudy, collections]);

  const [downloading, setDownloading] = useState<string | null>(null); // SeriesUID being opened
  /** The open in progress: what, which stage, since when (shown with the elapsed time). */
  const [opening, setOpening] = useState<{ label: string; stage: string; since: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!opening) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [opening]);

  /**
   * Open through the session with progress, and keep the proxy indicator
   * honest: a refused or unreachable proxy turns it off, a study that opened
   * turns it on.
   */
  const openWithProgress = useCallback(
    async (label: string, open: (onStage: (stage: string) => void) => Promise<unknown>) => {
      const since = Date.now();
      setNow(since);
      setOpening({ label, stage: 'Starting', since });
      try {
        await open((stage) => setOpening({ label, stage, since }));
        setProxyResult(true);
      } catch (e) {
        if (isIdcProxyError(e)) setProxyResult(false);
        throw e;
      } finally {
        setOpening(null);
      }
    },
    [setProxyResult]
  );

  // Opening the panel makes no network request ("the only network requests
  // are downloads you start"): only the local cache size is read. The proxy
  // check and the collection list wait for the first search or "List
  // collections". After a failure, a later search tries again once a short
  // back-off has passed (lib/idc/retry); Retry tries again at once.
  useEffect(() => {
    void getCacheUsage().then(setCacheUsage);
  }, []);
  const checkProxy = useCallback(
    (force: boolean) => {
      if (proxyInFlight.current) return;
      if (!force && !retryDue(proxyRetry.current, Date.now())) return;
      proxyInFlight.current = true;
      setProxyChecking(true);
      void pingProxy().then((ok) => {
        proxyInFlight.current = false;
        setProxyChecking(false);
        setProxyResult(ok);
      });
    },
    [setProxyResult]
  );
  const loadCollections = useCallback((force: boolean) => {
    if (collectionsInFlight.current) return;
    if (!force && !retryDue(collectionsRetry.current, Date.now())) return;
    collectionsInFlight.current = true;
    setCollectionsStatus('loading');
    const done = (ok: boolean) => {
      collectionsInFlight.current = false;
      collectionsRetry.current = recordResult(collectionsRetry.current, ok, Date.now());
      setCollectionsStatus(ok ? 'idle' : 'error');
    };
    void listCollections().then(
      (list) => {
        setCollections(list);
        done(true);
      },
      () => done(false)
    );
  }, []);
  const goOnline = useCallback(() => {
    checkProxy(false);
    // The list kept from earlier in the session is not asked for again.
    if (collections === null) loadCollections(false);
  }, [checkProxy, loadCollections, collections]);

  const handleSearch = useCallback(async () => {
    if (dateError) return;
    goOnline();
    setSearching(true);
    setError(null);
    setResults([]);
    setExpanded(new Set());
    setSeriesByStudy({});
    const run = (async (): Promise<SearchOutcome> => {
      try {
        const studies = await searchStudies({
          ...(collection && { collection }),
          ...(patientId && { PatientID: patientId.trim() }),
          ...(modality && { ModalitiesInStudy: modality }),
          ...(studyDescription && { StudyDescription: studyDescription.trim() }),
          ...(studyDate && { StudyDate: studyDate }),
          limit: SEARCH_LIMIT,
        });
        return { results: studies, error: studies.length === 0 ? NO_MATCH : null };
      } catch (e) {
        return { results: [], error: (e as Error).message };
      }
    })();
    pendingSearch = run;
    const out = await run;
    // Kept even when the panel went away meanwhile; a panel shown again takes it (see below).
    if (pendingSearch === run) {
      pendingSearch = null;
      kept = { ...kept, results: out.results, error: out.error, expanded: new Set(), seriesByStudy: {} };
    }
    setResults(out.results);
    setError(out.error);
    setSearching(false);
  }, [collection, patientId, modality, studyDescription, studyDate, dateError, goOnline]);

  // Shown again while a search started earlier is still running: its result lands here.
  useEffect(() => {
    const run = pendingSearch;
    if (!run) return;
    let alive = true;
    void run.then((out) => {
      if (!alive) return;
      setResults(out.results);
      setError(out.error);
      setSearching(false);
    });
    return () => {
      alive = false;
    };
  }, []);

  const toggleStudy = useCallback(
    async (study: IdcStudy) => {
      const next = new Set(expanded);
      if (next.has(study.StudyInstanceUID)) {
        next.delete(study.StudyInstanceUID);
        setExpanded(next);
        return;
      }
      next.add(study.StudyInstanceUID);
      setExpanded(next);
      // Lazy-load series on first expand. Subsequent toggles reuse the
      // cached list so the user can collapse + re-expand without
      // re-roundtripping.
      if (!seriesByStudy[study.StudyInstanceUID]) {
        try {
          const series = await listSeries(study.StudyInstanceUID);
          setSeriesByStudy((m) => ({ ...m, [study.StudyInstanceUID]: series }));
        } catch (e) {
          setError(`Series list failed: ${(e as Error).message}`);
        }
      }
    },
    [expanded, seriesByStudy]
  );

  const handleDownload = useCallback(
    async (series: IdcSeries) => {
      setDownloading(series.SeriesInstanceUID);
      try {
        const name = seriesLabel(series);
        // The study's series let a SEG / RTSTRUCT / SR open on its image series.
        const studySeries = (seriesByStudy[series.StudyInstanceUID] ?? []).map((x) => ({
          SeriesInstanceUID: x.SeriesInstanceUID,
          Modality: x.Modality,
          name: seriesLabel(x),
        }));
        await openWithProgress(name, (onStage) =>
          openIdcSeries(series.StudyInstanceUID, series.SeriesInstanceUID, name, studySeries, { onStage })
        );
      } catch (e) {
        pushError(`Could not open the IDC series: ${(e as Error).message}`, { kind: 'study' });
      } finally {
        setDownloading(null);
      }
    },
    [pushError, seriesByStudy, openWithProgress]
  );

  // The profile's last IDC study (UIDs only), offered after a reload. Local files are not
  // listed here: the browser cannot reopen them without the user choosing them again.
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const volume = useAppStore((s) => s.volume);
  const [lastStudy, setLastStudy] = useState<OpenStudyRef | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (profileId) void loadLastIdcStudy(profileId).then((r) => !cancelled && setLastStudy(r));
    else setLastStudy(null);
    return () => {
      cancelled = true;
    };
  }, [profileId, volume]);
  const reopenLast = useCallback(async () => {
    if (!profileId) return;
    setDownloading(lastStudy && lastStudy.origin === 'idc' ? (lastStudy.seriesInstanceUID ?? lastStudy.studyInstanceUID) : null);
    try {
      await openWithProgress(lastStudy?.name ?? 'the last IDC study', (onStage) =>
        reopenLastIdcStudy(profileId, (study, series, name) => openIdcSeries(study, series, name, [], { onStage }))
      );
    } catch (e) {
      pushError(`Could not reopen the IDC study: ${(e as Error).message}`, { kind: 'study' });
    } finally {
      setDownloading(null);
    }
  }, [profileId, lastStudy, pushError, openWithProgress]);

  const handleClearCache = useCallback(async () => {
    await clearCache();
    setCacheUsage({ bytes: 0, series: 0 });
  }, []);

  const cacheLabel = useMemo(() => {
    if (cacheUsage.series === 0) return 'none';
    const mb = cacheUsage.bytes / (1024 * 1024);
    return mb >= 1024
      ? `${(mb / 1024).toFixed(1)} GB · ${cacheUsage.series} series`
      : `${mb.toFixed(0)} MB · ${cacheUsage.series} series`;
  }, [cacheUsage]);

  const collectionName = useMemo(() => {
    const names = new Map((collections ?? []).map((c) => [c.id, c.name]));
    return (id: string) => names.get(id) ?? id;
  }, [collections]);

  const hasFilters = Boolean(collection || patientId || modality || studyDescription || studyDate);
  const clearFilters = useCallback(() => {
    setCollection('');
    setPatientId('');
    setModality('');
    setStudyDescription('');
    setStudyDate('');
    setError(null);
  }, []);

  return (
    <>
      <Section title="Search the public archive (IDC)">
        <p className="text-body-sm text-muted">
          Public cancer imaging from the NCI Imaging Data Commons, which mirrors TCIA. Series stream into the
          viewer; nothing is uploaded.
        </p>
        {/* Under the text, not beside the heading: at 1024 px the heading was squeezed into one word a line (#270). */}
        <div className="flex min-h-6 items-center gap-1">
          <span className="flex items-center gap-1.5 text-caption text-muted" title="The IDC proxy serves the images">
            {proxyOk !== null && !proxyChecking && <StatusDot status={proxyOk ? 'success' : 'warning'} />}
            {proxyChecking
              ? 'Checking the image proxy'
              : proxyOk === null
                ? 'Image proxy checked when you search'
                : proxyOk
                  ? 'Image proxy reachable'
                  : 'Image proxy not reachable'}
          </span>
          {proxyOk === false && !proxyChecking && (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Retry the image proxy check"
              title="Retry"
              onClick={() => checkProxy(true)}
            >
              <RotateCw aria-hidden />
            </Button>
          )}
        </div>
        {lastStudy && lastStudy.origin === 'idc' && volume?.studyInstanceUID !== lastStudy.studyInstanceUID && (
          <Button size="sm" variant="secondary" disabled={downloading !== null} onClick={() => void reopenLast()} title={lastStudy.name}>
            Reopen last IDC study
          </Button>
        )}
        <form
          className="grid grid-cols-2 gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void handleSearch();
          }}
        >
          <div className="col-span-2 flex items-end gap-2">
            <Field label="Collection" className="flex-1">
              <Select value={collection} onChange={(e) => setCollection(e.target.value)} data-reopen="radiology-idc">
                <option value="">{collectionsStatus === 'loading' ? 'Any (loading the list)' : 'Any'}</option>
                {(collections ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.cancerTypes ? ` · ${c.cancerTypes}` : ''}
                  </option>
                ))}
              </Select>
            </Field>
            {collections === null &&
              collectionsStatus !== 'loading' &&
              (collectionsStatus === 'error' ? (
                <Button variant="ghost" aria-label="Retry the collection list" onClick={() => loadCollections(true)}>
                  Retry
                </Button>
              ) : (
                <Button variant="secondary" onClick={goOnline} title="Fetch the list of IDC collections">
                  List collections
                </Button>
              ))}
          </div>
          {collectionsStatus === 'error' && (
            <InlineMessage tone="danger" className="col-span-2 -mt-1">
              Could not load the collection list.
            </InlineMessage>
          )}
          <Field label="Patient ID" className="col-span-2">
            <Input value={patientId} onChange={(e) => setPatientId(e.target.value)} placeholder="e.g. TCGA-CC-A8KK" />
          </Field>
          <Field label="Modality" className="col-span-2">
            {/* DICOM (0008,0060) codes: "PT", not "PET". Empty omits the filter. */}
            <Select value={modality} onChange={(e) => setModality(e.target.value)}>
              <option value="">Any</option>
              {MODALITIES.map(([code, name]) => (
                <option key={code} value={code}>
                  {code} · {name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Study description" className="col-span-2">
            <Input
              value={studyDescription}
              onChange={(e) => setStudyDescription(e.target.value)}
              placeholder="abdomen, brain, chest"
            />
          </Field>
          <Field
            label="Study date"
            help={dateError ? <span className="text-danger">{dateError}</span> : 'A year, a range such as 2010-2015, a month or a day'}
            className="col-span-2"
          >
            <Input
              value={studyDate}
              onChange={(e) => setStudyDate(e.target.value)}
              placeholder="2010-2015"
              aria-invalid={dateError ? true : undefined}
            />
          </Field>
          <div className="col-span-2 flex items-center gap-2">
            <Button type="submit" variant="primary" disabled={searching || Boolean(dateError)}>
              {searching ? <Loader2 className="animate-spin" /> : <Search />}
              Search
            </Button>
            {hasFilters && (
              <Button variant="ghost" onClick={clearFilters}>
                Clear filters
              </Button>
            )}
          </div>
        </form>
        {error && <InlineMessage tone={error.startsWith('No studies') ? 'neutral' : 'danger'}>{error}</InlineMessage>}
        {opening && (
          <InlineMessage role="status">
            <span className="flex items-center gap-1.5">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden />
              <span className="min-w-0 flex-1 truncate" title={opening.label}>
                {opening.stage}: {opening.label}
              </span>
              <span className="shrink-0 tabular-nums text-muted">{Math.max(0, Math.round((now - opening.since) / 1000))} s</span>
            </span>
          </InlineMessage>
        )}
      </Section>
      {results.length > 0 && (
        <Section
          title={
            results.length === SEARCH_LIMIT
              ? `First ${count(SEARCH_LIMIT, 'study', 'studies')}`
              : count(results.length, 'study', 'studies')
          }
        >
          <ul className="-mx-3 border-y border-line" aria-label="Studies">
            {results.map((s) => {
              const isOpen = expanded.has(s.StudyInstanceUID);
              const series = seriesByStudy[s.StudyInstanceUID];
              return (
                <li key={s.StudyInstanceUID} className="border-b border-line last:border-b-0">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => void toggleStudy(s)}
                    title={[s.PatientID, collectionName(s.Collection), s.StudyDescription].filter(Boolean).join(' · ')}
                    className="flex w-full items-start gap-1.5 px-3 py-1.5 text-left hover:bg-hover"
                  >
                    <ChevronRight
                      aria-hidden
                      className={cn('mt-0.5 h-4 w-4 shrink-0 text-subtle transition-transform', isOpen && 'rotate-90')}
                    />
                    {/* Nothing is cut: a long ID or description wraps (#154). */}
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2">
                        <span className="min-w-0 flex-1 text-body font-medium text-fg [overflow-wrap:anywhere]">
                          {s.PatientID || 'No patient ID'}
                        </span>
                        <span className="shrink-0 text-caption text-subtle tabular-nums">{formatDicomDate(s.StudyDate)}</span>
                      </span>
                      {s.Modalities.length > 0 && (
                        <span className="block text-caption text-muted [overflow-wrap:anywhere]">{s.Modalities.join(', ')}</span>
                      )}
                      <span className="block text-caption text-muted [overflow-wrap:anywhere]">
                        {[collectionName(s.Collection), s.StudyDescription].filter(Boolean).join(' · ')}
                        <span className="whitespace-nowrap tabular-nums">
                          {' '}
                          · {count(s.NumberOfSeries, 'series', 'series')} · {count(s.NumberOfInstances, 'image')}
                        </span>
                      </span>
                    </span>
                  </button>
                  {isOpen && (
                    <ul className="pb-1">
                      {series === undefined ? (
                        <li className="py-1.5 pl-8 pr-3 text-caption text-muted">Loading series</li>
                      ) : series.length === 0 ? (
                        <li className="py-1.5 pl-8 pr-3 text-caption text-muted">This study has no series.</li>
                      ) : (
                        series
                          .slice()
                          .sort((a, b) => a.SeriesNumber - b.SeriesNumber)
                          .map((sr) => (
                            <li key={sr.SeriesInstanceUID} className="flex items-start gap-2 py-1 pl-8 pr-3">
                              <span className="mt-0.5 min-w-10 shrink-0 text-caption font-medium text-muted">{sr.Modality}</span>
                              <span className="min-w-0 flex-1">
                                <span className="block text-body-sm text-fg [overflow-wrap:anywhere]">
                                  {sr.SeriesDescription || `Series ${sr.SeriesNumber}`}
                                </span>
                                <span className="block text-caption text-subtle tabular-nums [overflow-wrap:anywhere]">
                                  {sr.SeriesDescription && sr.SeriesNumber ? `Series ${sr.SeriesNumber} · ` : ''}
                                  {count(sr.NumberOfInstances, 'image')}
                                  {sr.BodyPart && ` · ${sr.BodyPart}`}
                                </span>
                              </span>
                              <Button
                                size="xs"
                                onClick={() => void handleDownload(sr)}
                                disabled={downloading !== null}
                                title="Open this series in the viewer"
                              >
                                {downloading === sr.SeriesInstanceUID && <Loader2 className="animate-spin" />}
                                Open
                              </Button>
                            </li>
                          ))
                      )}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </Section>
      )}
      {cacheUsage.series > 0 && (
        <Section title="Cache">
          <div className="flex items-center justify-between gap-2 text-body-sm text-muted">
            <span>Files kept by earlier versions: {cacheLabel}</span>
            <Button size="xs" variant="ghost" onClick={() => void handleClearCache()}>
              <Trash2 /> Clear
            </Button>
          </div>
        </Section>
      )}
    </>
  );
}

/** Studies per search. */
const SEARCH_LIMIT = 50;

const MODALITIES: Array<[string, string]> = [
  ['CT', 'Computed tomography'],
  ['MR', 'Magnetic resonance'],
  ['PT', 'PET'],
  ['CR', 'Computed radiography'],
  ['DX', 'Digital radiography'],
  ['MG', 'Mammography'],
  ['US', 'Ultrasound'],
  ['NM', 'Nuclear medicine'],
  ['XA', 'X-ray angiography'],
  ['RF', 'Radiofluoroscopy'],
  ['SC', 'Secondary capture'],
  ['SR', 'Structured report'],
  ['SEG', 'Segmentation'],
  ['RTSTRUCT', 'RT structure set'],
  ['RTDOSE', 'RT dose'],
  ['RTPLAN', 'RT plan'],
  ['RTIMAGE', 'RT image'],
  ['SM', 'Slide microscopy'],
  ['OT', 'Other'],
];

/** 20100115 → 2010-01-15; anything else unchanged. */
function formatDicomDate(d: string | undefined): string {
  if (!d) return '';
  return /^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : d;
}
