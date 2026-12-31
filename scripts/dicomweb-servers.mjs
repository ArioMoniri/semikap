// DICOMweb servers of a self-hosted web deployment (A3). The public build
// streams slides from the IDC only. A deployment that serves TAMIAS itself
// lists its own servers at build time in TAMIAS_DICOMWEB_SERVERS (a JSON array
// of { "name", "url" }, url the DICOMweb root), or in the JSON file that
// TAMIAS_DICOMWEB_SERVERS_FILE names. The build adds each server's origin to
// connect-src of the page's Content-Security-Policy, and to no other
// directive; the app offers exactly these servers. See docs/DEPLOY.md.

/** @typedef {{ name: string, url: string }} DicomwebServerConfig */

/**
 * Check one server entry. Only https (http only for 127.0.0.1 and localhost,
 * for a server on the same machine), no user name or password in the URL, no
 * query or fragment, a name of 1 to 60 printable characters.
 * @param {unknown} entry
 * @param {number} i
 * @returns {DicomwebServerConfig}
 */
export function checkServerEntry(entry, i) {
  const where = `DICOMweb server ${i + 1}`;
  if (!entry || typeof entry !== 'object') throw new Error(`${where}: give an object with "name" and "url".`);
  const { name, url } = /** @type {Record<string, unknown>} */ (entry);
  if (typeof name !== 'string' || !/^[^\u0000-\u001f<>"]{1,60}$/.test(name.trim())) {
    throw new Error(`${where}: "name" must be 1 to 60 characters.`);
  }
  if (typeof url !== 'string') throw new Error(`${where}: "url" must be text.`);
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`${where}: "url" is not a URL.`);
  }
  const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) {
    throw new Error(`${where}: "url" must use https (http only for a server on this machine).`);
  }
  if (u.username || u.password) throw new Error(`${where}: "url" must not hold a user name or password.`);
  if (u.search || u.hash) throw new Error(`${where}: "url" must not have a query or a fragment.`);
  return { name: name.trim(), url: u.href.replace(/\/+$/, '') };
}

/**
 * The servers configured for this build: [] when none.
 * @param {Record<string, string | undefined>} env
 * @param {(path: string) => string} readFile
 * @returns {DicomwebServerConfig[]}
 */
export function configuredDicomwebServers(env, readFile) {
  let text = env.TAMIAS_DICOMWEB_SERVERS;
  if (!text && env.TAMIAS_DICOMWEB_SERVERS_FILE) text = readFile(env.TAMIAS_DICOMWEB_SERVERS_FILE);
  if (!text || !text.trim()) return [];
  let list;
  try {
    list = JSON.parse(text);
  } catch (e) {
    throw new Error(`TAMIAS_DICOMWEB_SERVERS is not valid JSON: ${/** @type {Error} */ (e).message}`);
  }
  if (!Array.isArray(list)) throw new Error('TAMIAS_DICOMWEB_SERVERS must be a JSON array of { "name", "url" }.');
  if (list.length > 20) throw new Error('TAMIAS_DICOMWEB_SERVERS lists more than 20 servers.');
  return list.map(checkServerEntry);
}

/**
 * The page with the servers' origins added to connect-src of its CSP meta tag
 * (and nothing else changed). The same HTML when the list is empty.
 * @param {string} html
 * @param {DicomwebServerConfig[]} servers
 * @returns {string}
 */
export function withDicomwebConnectSources(html, servers) {
  if (servers.length === 0) return html;
  const origins = [...new Set(servers.map((s) => new URL(s.url).origin))];
  let changed = 0;
  const out = html.replace(/(http-equiv="Content-Security-Policy"\s+content="[^"]*?connect-src )/, (m) => {
    changed++;
    return `${m}${origins.join(' ')} `;
  });
  if (changed !== 1) throw new Error('index.html has no connect-src in its Content-Security-Policy.');
  return out;
}
