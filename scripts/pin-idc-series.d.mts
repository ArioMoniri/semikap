export interface SeriesPinOut {
  files: number;
  bytes: number;
  listing: string;
  /** With `hashMultipart`: SHA-256 of each object uploaded in parts. */
  sha256?: Record<string, string>;
  /** Without it: the names of the objects uploaded in parts. */
  multipart?: string[];
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** The pin of one IDC series, from its listing (and, with `hashMultipart`, its multipart objects). */
export function pinSeries(uuid: string, opts?: { fetchImpl?: FetchLike; hashMultipart?: boolean }): Promise<SeriesPinOut>;

/** Whether a series as listed (or pinned again) is not its pin. */
export function seriesDiffers(got: SeriesPinOut, pin: { files: number; bytes: number; listing: string; sha256?: Record<string, string> }): boolean;
