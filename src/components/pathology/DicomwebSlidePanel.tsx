import { useEffect, useState } from 'react';
import { Globe, Plus } from 'lucide-react';
import { Button } from '../ui/Button';
import { isTauri } from '../../lib/desktop/updater';
import { searchSlideSeries, type SlideSeries } from '../../lib/pathology/dicomweb/client';
import {
  deploymentServers,
  desktopServers,
  hostOf,
  IDC_SERVER,
  removeDesktopServer,
  requestDesktopServer,
  setAllowedDicomwebServers,
  type DicomwebServer,
} from '../../lib/pathology/dicomweb/servers';
import { encodeDicomwebSlide } from '../../lib/pathology/tilesources/dicomweb-ref';
import type { PickedSlide } from '../../types';

interface Props {
  /** The active profile: desktop servers are kept per profile. */
  profile: string | null;
  onPicked(slide: PickedSlide): void;
}

const field = 'w-full rounded border border-line bg-raised px-1.5 py-0.5 font-mono text-caption focus:border-line-strong';
const UID = /^[0-9.]{1,64}$/;

/** A slide streamed from a DICOMweb server (A3): the IDC, the servers of a
 *  self-hosted deployment, or (desktop) servers the user allowed. */
export function DicomwebSlidePanel({ profile, onPicked }: Props) {
  const desktop = isTauri();
  const [servers, setServers] = useState<DicomwebServer[]>(() => [IDC_SERVER, ...deploymentServers()]);
  const [server, setServer] = useState(IDC_SERVER.url);
  const [study, setStudy] = useState('');
  const [series, setSeries] = useState('');
  const [found, setFound] = useState<SlideSeries[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (!desktop || !profile) return;
    let live = true;
    void desktopServers(profile).then(
      (list) => {
        if (!live) return;
        setAllowedDicomwebServers(list.map((s) => s.url));
        setServers([IDC_SERVER, ...deploymentServers(), ...list]);
      },
      () => undefined
    );
    return () => {
      live = false;
    };
  }, [desktop, profile]);

  const chosen = servers.find((s) => s.url === server) ?? IDC_SERVER;
  const open = (s: { study: string; series: string; description?: string }) => {
    const label = s.description ? `${s.description} (${hostOf(chosen.url)})` : `Slide on ${hostOf(chosen.url)}`;
    onPicked({
      name: label,
      bytes: encodeDicomwebSlide({ server: chosen.url, study: s.study, series: s.series }),
      format: 'dicom',
      hint: `dicomweb:${hostOf(chosen.url)}`,
    });
  };
  const list = async () => {
    setBusy(true);
    setProblem(null);
    try {
      setFound(await searchSlideSeries(chosen.url, { limit: 25, ...(UID.test(study.trim()) ? { study: study.trim() } : {}) }));
    } catch (e) {
      setProblem((e as Error).message);
      setFound(null);
    } finally {
      setBusy(false);
    }
  };
  const add = async () => {
    if (!profile) return;
    setProblem(null);
    try {
      const mine = await requestDesktopServer(profile, newName || hostOf(newUrl), newUrl);
      setAllowedDicomwebServers(mine.map((s) => s.url));
      setServers([IDC_SERVER, ...deploymentServers(), ...mine]);
      setAdding(false);
      setNote('Server added for this profile. Reload the app (View, Reload) before opening its slides: only then may the app contact it.');
    } catch (e) {
      setProblem((e as Error).message || 'The server was not added.');
    }
  };

  return (
    <div className="space-y-2 text-body-sm" data-testid="dicomweb-panel">
      <div className="flex items-center gap-1.5">
        <Globe className="h-3.5 w-3.5 text-muted" />
        <label htmlFor="dicomweb-server" className="text-caption">
          Server
        </label>
        <select
          id="dicomweb-server"
          value={server}
          onChange={(e) => {
            setServer(e.target.value);
            setFound(null);
          }}
          className="min-w-0 flex-1 rounded border border-line bg-raised px-1.5 py-0.5 text-caption"
        >
          {servers.map((s) => (
            <option key={s.url} value={s.url}>
              {s.name}
              {s.kind === 'idc' ? '' : ` (${hostOf(s.url)})`}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-1">
        <label htmlFor="dicomweb-study" className="block text-caption">
          Study UID (optional for the list)
        </label>
        <input id="dicomweb-study" value={study} onChange={(e) => setStudy(e.target.value)} className={field} spellCheck={false} />
        <label htmlFor="dicomweb-series" className="block text-caption">
          Series UID
        </label>
        <input id="dicomweb-series" value={series} onChange={(e) => setSeries(e.target.value)} className={field} spellCheck={false} />
      </div>
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void list()}>
          List slides
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={!UID.test(study.trim()) || !UID.test(series.trim())}
          onClick={() => open({ study: study.trim(), series: series.trim() })}
        >
          Open series
        </Button>
      </div>
      {busy ? (
        <p role="status" className="text-caption text-muted">
          Asking {hostOf(chosen.url)}…
        </p>
      ) : null}
      {found ? (
        found.length === 0 ? (
          <p className="text-caption text-muted">No slide series found.</p>
        ) : (
          <ul className="max-h-60 space-y-1 overflow-y-auto" aria-label="Slide series on the server">
            {found.map((s) => (
              <li key={s.series} className="flex items-center justify-between gap-2 rounded-sm border border-line px-1.5 py-1">
                <span className="min-w-0 truncate" title={s.series}>
                  {s.description || 'Slide'}
                  <span className="text-caption text-muted">
                    {s.date ? ` · ${s.date.slice(0, 4)}-${s.date.slice(4, 6)}-${s.date.slice(6, 8)}` : ''}
                    {s.instances !== null ? ` · ${s.instances} images` : ''} · …{s.series.slice(-8)}
                  </span>
                </span>
                <Button size="sm" variant="outline" onClick={() => open(s)}>
                  Open
                </Button>
              </li>
            ))}
          </ul>
        )
      ) : null}
      {chosen.kind === 'desktop' && profile ? (
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            void removeDesktopServer(profile, chosen.url).then((mine) => {
              setAllowedDicomwebServers(mine.map((s) => s.url));
              setServers([IDC_SERVER, ...deploymentServers(), ...mine]);
              setServer(IDC_SERVER.url);
              setFound(null);
            }, (e: unknown) => setProblem((e as Error).message))
          }
        >
          Remove this server
        </Button>
      ) : null}
      {problem ? (
        <p role="alert" className="text-caption text-danger">
          {problem}
        </p>
      ) : null}
      {note ? <p className="text-caption text-muted">{note}</p> : null}
      <p className="text-caption text-subtle">
        Only the parts of the slide in view are fetched, from this server only. Nothing is uploaded.
      </p>
      {desktop ? (
        adding ? (
          <div className="space-y-1 rounded-sm border border-line p-1.5">
            <label htmlFor="dicomweb-new-name" className="block text-caption">
              Name
            </label>
            <input id="dicomweb-new-name" value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={60} className={field} />
            <label htmlFor="dicomweb-new-url" className="block text-caption">
              DICOMweb address (https://…)
            </label>
            <input id="dicomweb-new-url" value={newUrl} onChange={(e) => setNewUrl(e.target.value)} className={field} spellCheck={false} />
            <p className="text-caption text-muted">
              The app asks you in a window of its own to allow this server. Slides you open from it are read from it only.
            </p>
            <div className="flex gap-1.5">
              <Button size="sm" variant="primary" disabled={!profile || !newUrl.trim()} onClick={() => void add()}>
                Ask to allow
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <Button size="sm" variant="ghost" disabled={!profile} onClick={() => setAdding(true)} className="gap-1">
            <Plus className="h-3 w-3" /> Add a server
          </Button>
        )
      ) : (
        <p className="text-caption text-subtle" data-testid="dicomweb-web-note">
          Other servers: a self-hosted copy of TAMIAS lists them when it is built (see docs/DEPLOY.md).
        </p>
      )}
    </div>
  );
}
