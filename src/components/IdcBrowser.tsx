import { useCallback, useEffect, useMemo, useState } from 'react';
import { Search, Loader2, Trash2, ChevronRight } from 'lucide-react';
import {
  searchStudies,
  listSeries,
  pingProxy,
  seriesLabel,
  getCacheUsage,
  clearCache,
  type IdcStudy,
  type IdcSeries,
} from '../lib/idc/dicomweb';
import { useAppStore } from '../lib/state/store';
import { Button } from './ui/Button';
import { Field, Input, Select } from './ui/Input';
import { InlineMessage, Section } from './ui/Panel';
import { StatusDot } from './ui/Tag';
import { cn } from '../lib/ui/cn';
import { openIdcSeries } from '../lib/ohif/session';
import { useBenchmarkStore } from '../lib/state/benchmarkStore';
import { loadOpenStudy, reopenLastIdcStudy, type OpenStudyRef } from '../lib/state/profile-data';

/**
 * IDC (Imaging Data Commons) browser panel.
 *
 * Talks to the public IDC DICOMweb proxy (no auth, no Pyodide, no backend)
 * to give the radiology tab a "search and download a public cancer-imaging
 * dataset" affordance. Workflow:
 *   1. User picks filters (PatientID, modality, date, free-text desc).
 *   2. searchStudies() runs QIDO-RS — returns up to `limit` matching
 *      studies, each with their series count + modality list.
 *   3. User expands a study → listSeries() runs (one round-trip per click).
 *   4. User picks a series → it opens in the OHIF viewer through OHIF's
 *      `idc` DICOMweb data source (ohif/app-config.js), which streams the
 *      instances from the same proxy.
 *
 * Privacy model: every query + download hits ONE host (the IDC public
 * proxy). The host is allowlisted in the strict CSP. We don't send any
 * cookies, identifiers, or telemetry — these are read-only public data
 * requests. The "no upload" promise of the app is preserved: nothing
 * the user picks/loads ever leaves the device, and IDC downloads are
 * one-way INTO the device.
 */
export function IdcBrowser() {
  const pushError = useAppStore((s) => s.pushError);
  const [proxyOk, setProxyOk] = useState<boolean | null>(null);
  const [cacheUsage, setCacheUsage] = useState<{ bytes: number; series: number }>({
    bytes: 0,
    series: 0,
  });

  // Filter state — kept simple. Power users can use the IDC web portal.
  const [patientId, setPatientId] = useState('');
  const [modality, setModality] = useState('');
  const [studyDescription, setStudyDescription] = useState('');
  const [studyDate, setStudyDate] = useState('');

  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<IdcStudy[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Per-study expansion + series load. `expanded` is a Set keyed by
  // StudyInstanceUID so expanding multiple studies in parallel works.
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [seriesByStudy, setSeriesByStudy] = useState<Record<string, IdcSeries[]>>({});

  const [downloading, setDownloading] = useState<string | null>(null); // SeriesUID being opened

  // Check the proxy and the cache when the panel mounts. Cheap calls (HEAD
  // ping + OPFS dir-walk) that keep the panel honest about whether opening
  // will work and how much disk is in use.
  useEffect(() => {
    void pingProxy().then(setProxyOk);
    void getCacheUsage().then(setCacheUsage);
  }, []);

  const handleSearch = useCallback(async () => {
    setSearching(true);
    setError(null);
    setResults([]);
    setExpanded(new Set());
    setSeriesByStudy({});
    try {
      // When StudyDescription is set we post-filter the
      // results on the client (the IDC proxy doesn't accept that filter
      // server-side). With the default limit=50 the client-side filter
      // would frequently return 0 even when matches existed deeper in
      // the result set. Bump the server-side cap to 500 specifically
      // for that path so the description filter actually narrows from
      // a useful sample. Plain searches (no description) keep limit=50.
      const wantsClientFilter = Boolean(studyDescription.trim());
      const studies = await searchStudies({
        ...(patientId && { PatientID: patientId.trim() }),
        ...(modality && { ModalitiesInStudy: modality.trim() }),
        ...(studyDescription && { StudyDescription: studyDescription.trim() }),
        ...(studyDate && { StudyDate: normalizeStudyDate(studyDate) }),
        limit: wantsClientFilter ? 500 : 50,
      });
      setResults(studies);
      if (studies.length === 0) {
        setError(
          wantsClientFilter
            ? `No studies match these filters. The archive cannot filter on study description, so only the first 500 studies were checked for "${studyDescription.trim()}". Add a modality or date, or try another keyword.`
            : 'No studies match these filters. Remove one, or widen the date range.'
        );
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSearching(false);
    }
  }, [patientId, modality, studyDescription, studyDate]);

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
        await openIdcSeries(series.StudyInstanceUID, series.SeriesInstanceUID, name);
      } catch (e) {
        pushError(`Could not open the IDC series: ${(e as Error).message}`);
      } finally {
        setDownloading(null);
      }
    },
    [pushError]
  );

  // The profile's last IDC study (UIDs only), offered after a reload. Local files are not
  // listed here: the browser cannot reopen them without the user choosing them again.
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const volume = useAppStore((s) => s.volume);
  const [lastStudy, setLastStudy] = useState<OpenStudyRef | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (profileId) void loadOpenStudy(profileId).then((r) => !cancelled && setLastStudy(r?.origin === 'idc' ? r : null));
    return () => {
      cancelled = true;
    };
  }, [profileId, volume]);
  const reopenLast = useCallback(async () => {
    if (!profileId) return;
    setDownloading(lastStudy && lastStudy.origin === 'idc' ? (lastStudy.seriesInstanceUID ?? lastStudy.studyInstanceUID) : null);
    try {
      await reopenLastIdcStudy(profileId, openIdcSeries);
    } catch (e) {
      pushError(`Could not reopen the IDC study: ${(e as Error).message}`);
    } finally {
      setDownloading(null);
    }
  }, [profileId, lastStudy, pushError]);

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

  const hasFilters = Boolean(patientId || modality || studyDescription || studyDate);
  const clearFilters = useCallback(() => {
    setPatientId('');
    setModality('');
    setStudyDescription('');
    setStudyDate('');
    setError(null);
  }, []);

  return (
    <>
      <Section
        title="Search the IDC archive"
        actions={
          proxyOk === null ? undefined : (
            <span className="flex items-center gap-1.5 text-caption text-muted">
              <StatusDot status={proxyOk ? 'success' : 'warning'} />
              {proxyOk ? 'Reachable' : 'Not reachable'}
            </span>
          )
        }
      >
        <p className="text-body-sm text-muted">
          Public cancer imaging from the NCI Imaging Data Commons, which mirrors TCIA. Series stream into the
          viewer; nothing is uploaded.
        </p>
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
          <Field label="Patient ID">
            <Input value={patientId} onChange={(e) => setPatientId(e.target.value)} placeholder="e.g. TCGA-CC-A8KK" />
          </Field>
          <Field label="Modality">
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
          <Field label="Study date" help="A year, a range such as 2010-2015, or a day" className="col-span-2">
            <Input value={studyDate} onChange={(e) => setStudyDate(e.target.value)} placeholder="2010-2015" />
          </Field>
          <div className="col-span-2 flex items-center gap-2">
            <Button type="submit" variant="primary" disabled={searching}>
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
      </Section>
      {results.length > 0 && (
        <Section title={`${results.length} ${results.length === 1 ? 'study' : 'studies'}`}>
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
                    className="flex w-full items-start gap-1.5 px-3 py-1.5 text-left hover:bg-hover"
                  >
                    <ChevronRight
                      aria-hidden
                      className={cn('mt-0.5 h-4 w-4 shrink-0 text-subtle transition-transform', isOpen && 'rotate-90')}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2">
                        <span className="truncate text-body font-medium text-fg">{s.PatientID || 'No patient ID'}</span>
                        <span className="shrink-0 text-caption text-muted">{s.Modalities.join(', ')}</span>
                        <span className="ml-auto shrink-0 text-caption text-subtle tabular-nums">
                          {formatDicomDate(s.StudyDate)}
                        </span>
                      </span>
                      <span className="block truncate text-caption text-muted" title={s.StudyDescription}>
                        {s.StudyDescription ? `${s.StudyDescription} · ` : ''}
                        {s.NumberOfSeries} series · {s.NumberOfInstances} images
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
                            <li key={sr.SeriesInstanceUID} className="flex items-center gap-2 py-1 pl-8 pr-3">
                              <span className="w-10 shrink-0 text-caption font-medium text-muted">{sr.Modality}</span>
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-body-sm text-fg" title={sr.SeriesDescription}>
                                  {sr.SeriesDescription || `Series ${sr.SeriesNumber}`}
                                </span>
                                <span className="block text-caption text-subtle tabular-nums">
                                  {sr.NumberOfInstances} images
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

/**
 * v0.9.4 — coerce loose user date input into a DICOMweb-compliant
 * StudyDate filter value. The IDC proxy (Google Healthcare DICOM
 * store) only accepts:
 *   - YYYYMMDD            (single day)
 *   - YYYYMMDD-YYYYMMDD   (closed range)
 *   - -YYYYMMDD           (everything up to that day)
 *   - YYYYMMDD-           (everything from that day)
 *
 * Pre-v0.9.4 we just stripped dashes, so "2010" became "2010" (server
 * 400 "cannot be parsed as a date") and "2010-2015" became "20102015"
 * (same error). User report:
 *   "IDC search failed: 400 — 2010 cannot be parsed as a date"
 *
 * Now we expand each shorthand into a proper YYYYMMDD or
 * YYYYMMDD-YYYYMMDD range using sensible defaults:
 *   "2010"          → 20100101-20101231
 *   "2010-2015"     → 20100101-20151231
 *   "2010-01"       → 20100101-20100131
 *   "2010-01-15"    → 20100115
 *   "20100115"      → 20100115        (already valid)
 *   "2010-01-2015"  → 20100101-20151231 (interpreted as Y-M / Y range)
 *
 * Anything that doesn't match a known shape passes through as-is and
 * lets the server error so the user sees the raw message.
 */
function normalizeStudyDate(input: string): string {
  const raw = input.trim();
  if (!raw) return '';
  // Already in DICOM YYYYMMDD-YYYYMMDD shape (with optional open ends).
  if (/^\d{8}(-\d{8})?$/.test(raw) || /^-\d{8}$/.test(raw) || /^\d{8}-$/.test(raw)) {
    return raw;
  }
  // Range with a hyphen between two parts (each part = year, year-month, or year-month-day).
  const rangeMatch = raw.split(/\s*-\s*/);
  if (rangeMatch.length === 2 && rangeMatch[0] && rangeMatch[1]) {
    const start = expandDatePart(rangeMatch[0], 'start');
    const end = expandDatePart(rangeMatch[1], 'end');
    if (start && end) return `${start}-${end}`;
  }
  // Single year / year-month / year-month-day → expand to a single-day
  // or full-range filter as appropriate.
  if (/^\d{4}$/.test(raw)) {
    return `${raw}0101-${raw}1231`;
  }
  if (/^\d{4}-?\d{2}$/.test(raw)) {
    const y = raw.slice(0, 4);
    const m = raw.slice(-2);
    return `${y}${m}01-${y}${m}${lastDayOfMonth(+y, +m)}`;
  }
  if (/^\d{4}-?\d{2}-?\d{2}$/.test(raw)) {
    return raw.replace(/-/g, '');
  }
  // Unknown shape — let the server complain so the user sees a clear error.
  return raw;
}

function expandDatePart(part: string, edge: 'start' | 'end'): string | null {
  const t = part.trim();
  if (/^\d{4}$/.test(t)) {
    return edge === 'start' ? `${t}0101` : `${t}1231`;
  }
  if (/^\d{4}-?\d{2}$/.test(t)) {
    const y = t.slice(0, 4);
    const m = t.slice(-2);
    return edge === 'start' ? `${y}${m}01` : `${y}${m}${lastDayOfMonth(+y, +m)}`;
  }
  if (/^\d{4}-?\d{2}-?\d{2}$/.test(t)) {
    return t.replace(/-/g, '');
  }
  if (/^\d{8}$/.test(t)) return t;
  return null;
}

function lastDayOfMonth(year: number, monthIndex1: number): string {
  // monthIndex1 is 1-12; Date(y, m, 0).getDate() returns the last day
  // of month (m-1), which is exactly what we need.
  const d = new Date(year, monthIndex1, 0).getDate();
  return d.toString().padStart(2, '0');
}
