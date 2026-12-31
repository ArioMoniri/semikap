// The reference a streamed slide is opened from (A3). The rest of the app
// handles slides as bytes, so a slide on a DICOMweb server is opened from a
// small JSON reference instead of a file: the server and the study and series
// UIDs. Its SHA-256 identifies the slide for provenance; the inference worker
// opens the slide again from the same reference. It holds no patient
// attribute.

const KIND = 'tamias.dicomweb-slide';

export interface DicomwebSlideRef {
  /** DICOMweb root, without a trailing slash. */
  server: string;
  study: string;
  series: string;
}

/** The reference a streamed slide is opened from. */
export function encodeDicomwebSlide(ref: DicomwebSlideRef): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(JSON.stringify({ kind: KIND, version: 1, server: ref.server, study: ref.study, series: ref.series }));
}

/** The reference, or null when the bytes are not one. */
export function decodeDicomwebSlide(bytes: Uint8Array): DicomwebSlideRef | null {
  if (bytes.length > 4096 || bytes[0] !== 0x7b) return null;
  const head = new TextDecoder().decode(bytes.subarray(0, 40));
  if (!head.includes(KIND)) return null;
  try {
    const o = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    const uid = (v: unknown) => typeof v === 'string' && /^[0-9.]{1,64}$/.test(v);
    if (o.kind !== KIND || o.version !== 1 || typeof o.server !== 'string' || !uid(o.study) || !uid(o.series)) return null;
    return { server: o.server.replace(/\/+$/, ''), study: o.study as string, series: o.series as string };
  } catch {
    return null;
  }
}

