/**
 * Local-only file access for Transformers.js. The worker sets
 * `env.allowRemoteModels = false` and installs the fetch returned by
 * `createLocalFetch` as `env.fetch`, so every model file is read from blobs the user
 * picked or downloaded on purpose. Requests outside the local model prefix are refused,
 * apart from the self-hosted ONNX Runtime files that Transformers.js needs.
 */

export const LOCAL_MODEL_PREFIX = '/tamias-local-models/';

/** A model id that Transformers.js accepts as a hub id ("owner/name", no ".." or "--"). */
export function localModelId(name: string, version: string): string {
  const clean = (s: string) =>
    s
      .replace(/[^\w.]+/g, '-')
      .replace(/\.{2,}/g, '.')
      .replace(/-{2,}/g, '-')
      .replace(/^[-.]+|[-.]+$/g, '');
  return `local/${clean(name)}_${clean(version)}`;
}

type FetchLike = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface LocalFetchOptions {
  /** Origin of the app, for same-origin passthrough checks. */
  origin: string;
  /** Same-origin path prefixes allowed through to the real fetch (self-hosted runtime files). */
  passthroughPrefixes: readonly string[];
  fetch: FetchLike;
}

export function createLocalFetch(
  registry: ReadonlyMap<string, ReadonlyMap<string, Blob>>,
  opts: LocalFetchOptions,
): FetchLike {
  return async (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, opts.origin);
    if (url.origin === new URL(opts.origin).origin && url.pathname.startsWith(LOCAL_MODEL_PREFIX)) {
      const rest = decodeURIComponent(url.pathname.slice(LOCAL_MODEL_PREFIX.length));
      const parts = rest.split('/');
      const id = parts.slice(0, 2).join('/');
      const path = parts.slice(2).join('/');
      const blob = registry.get(id)?.get(path);
      if (!blob) return new Response(null, { status: 404, statusText: 'Not in the local model folder' });
      return new Response(blob, { status: 200, headers: { 'content-length': String(blob.size) } });
    }
    if (url.origin === new URL(opts.origin).origin && opts.passthroughPrefixes.some((p) => url.pathname.startsWith(p))) {
      return opts.fetch(url.href, init);
    }
    throw new Error(`Network request blocked: ${url.origin}${url.pathname}. Foundation models load only from local files.`);
  };
}

export type ChatContent = { type: 'image' } | { type: 'text'; text: string };
export interface ChatMessage {
  role: 'system' | 'user';
  content: ChatContent[];
}

/** Chat turns for a vision-language model: images first, then the question. */
export function buildChatMessages(prompt: string, images: number, system?: string): ChatMessage[] {
  const msgs: ChatMessage[] = [];
  if (system) msgs.push({ role: 'system', content: [{ type: 'text', text: system }] });
  msgs.push({
    role: 'user',
    content: [...Array.from({ length: images }, () => ({ type: 'image' as const })), { type: 'text', text: prompt }],
  });
  return msgs;
}
