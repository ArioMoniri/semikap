// DICOMweb servers slides can be streamed from (A3).
//
//   - The IDC public DICOMweb proxy, always (an allowed host of every build).
//   - Web: the servers a self-hosted deployment lists at build time
//     (scripts/dicomweb-servers.mjs, docs/DEPLOY.md); its CSP allows exactly
//     those. The public build lists none.
//   - Desktop: servers the user added, each one allowed in a dialog of the
//     operating system that the page cannot answer (src-tauri/src/
//     dicomweb.rs). They are stored per profile; the desktop shell adds the
//     origins allowed for any profile to the page's connect-src, and this
//     module offers only the active profile's.
// Nothing about a slide is sent anywhere but the server it is streamed from.

export interface DicomwebServer {
  /** Stable key: the DICOMweb root URL without a trailing slash. */
  url: string;
  name: string;
  kind: 'idc' | 'deployment' | 'desktop';
}

export const IDC_DICOMWEB =
  'https://proxy.imaging.datacommons.cancer.gov/current/viewer-only-no-downloads-see-tinyurl-dot-com-slash-3j3d9jyp/dicomWeb';

export const IDC_SERVER: DicomwebServer = { url: IDC_DICOMWEB, name: 'Imaging Data Commons (IDC)', kind: 'idc' };

/** The servers a self-hosted build lists; none in the public build and in tests. */
export function deploymentServers(): DicomwebServer[] {
  const list = typeof __TAMIAS_DICOMWEB_SERVERS__ !== 'undefined' ? __TAMIAS_DICOMWEB_SERVERS__ : [];
  return (list ?? []).map((s) => ({ url: s.url, name: s.name, kind: 'deployment' as const }));
}

/** Checks a URL typed for a new desktop server and returns its DICOMweb root. */
export function checkServerUrl(text: string): string {
  let u: URL;
  try {
    u = new URL(text.trim());
  } catch {
    throw new Error('Enter the full address of the DICOMweb service, starting with https://.');
  }
  const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) {
    throw new Error('The address must start with https:// (http:// only for a server on this computer).');
  }
  if (u.username || u.password) throw new Error('Leave the user name and password out of the address.');
  if (u.search || u.hash) throw new Error('Leave any ? or # part out of the address.');
  return u.href.replace(/\/+$/, '');
}

/** Servers the page may contact now. On the desktop the shell's CSP is the
 *  last word; here the list keeps a slide reference from naming any other. */
let allowed = new Set<string>([IDC_DICOMWEB, ...deploymentServers().map((s) => s.url)]);

/** Add the active profile's desktop servers (or, in a worker, the page's list). */
export function setAllowedDicomwebServers(urls: string[]): void {
  allowed = new Set([IDC_DICOMWEB, ...deploymentServers().map((s) => s.url), ...urls.map((u) => u.replace(/\/+$/, ''))]);
}

export function allowedDicomwebServers(): string[] {
  return [...allowed];
}

/** Throws unless the server may be contacted. */
export function assertDicomwebServerAllowed(url: string): void {
  if (!allowed.has(url.replace(/\/+$/, ''))) {
    throw new Error(`The DICOMweb server ${hostOf(url)} is not one this app may contact. Add it first (desktop) or ask the administrator (web).`);
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'with that address';
  }
}

// ── desktop ─────────────────────────────────────────────────────────────

type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
const invoke: () => Promise<Invoke> = () =>
  import('@tauri-apps/api/core').then((m) => m.invoke as unknown as Invoke);

interface StoredServer {
  url: string;
  name: string;
}

/** The desktop servers the user allowed for this profile. */
export async function desktopServers(profile: string, call: Invoke | null = null): Promise<DicomwebServer[]> {
  const list = await (call ?? (await invoke()))<StoredServer[]>('dicomweb_servers', { profile });
  return list.map((s) => ({ ...s, kind: 'desktop' as const }));
}

/** Ask the desktop shell to add a server for this profile. It shows its own
 *  dialog; resolves with the profile's servers, or rejects when not allowed.
 *  The page takes the new server into account after a reload (its CSP). */
export async function requestDesktopServer(
  profile: string,
  name: string,
  url: string,
  call: Invoke | null = null
): Promise<DicomwebServer[]> {
  const list = await (call ?? (await invoke()))<StoredServer[]>('dicomweb_add_server', { profile, name: name.trim(), url: checkServerUrl(url) });
  return list.map((s) => ({ ...s, kind: 'desktop' as const }));
}

export async function removeDesktopServer(profile: string, url: string, call: Invoke | null = null): Promise<DicomwebServer[]> {
  const list = await (call ?? (await invoke()))<StoredServer[]>('dicomweb_remove_server', { profile, url });
  return list.map((s) => ({ ...s, kind: 'desktop' as const }));
}
