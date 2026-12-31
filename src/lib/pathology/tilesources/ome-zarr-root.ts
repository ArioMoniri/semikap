// Finding an OME-Zarr image in a pick or a drop (A5), without loading the Zarr reader.

/** The root of an OME-Zarr image in a pick: the folder whose `.zattrs` or `zarr.json` has multiscales. */
export function omeZarrRoot(files: Array<{ path: string; bytes: Uint8Array }>): { dir: string; meta: Uint8Array } | null {
  const roots = files
    .filter((f) => /(^|\/)(\.zattrs|zarr\.json)$/.test(f.path))
    .filter((f) => {
      try {
        const j = JSON.parse(new TextDecoder().decode(f.bytes)) as Record<string, unknown>;
        const a = (j.attributes as Record<string, unknown> | undefined) ?? j;
        return Array.isArray((a.ome as Record<string, unknown> | undefined)?.multiscales ?? a.multiscales);
      } catch {
        return false;
      }
    })
    .sort((a, b) => a.path.split('/').length - b.path.split('/').length);
  const r = roots[0];
  return r ? { dir: r.path.includes('/') ? r.path.slice(0, r.path.lastIndexOf('/')) : '', meta: r.bytes } : null;
}
