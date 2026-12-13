/**
 * A slide (or the example) that could not be opened, split for the inline
 * error under the control that caused it: one sentence that names the file
 * once, and the rest (supported formats, how to convert) for a disclosure.
 * The loaders' messages already name the file (lib/pathology/tilesources);
 * this adds "Could not open …" only when one does not.
 */
export interface SlideProblem {
  /** The file's whole name (direction controls shown as U+FFFD), or null when the problem is not about one file. */
  name: string | null;
  /** The summary sentence is `before` + the name + `after`. */
  before: string;
  /** The name as shown: long names are cut in the middle. '' without a name. */
  shownName: string;
  after: string;
  /** What else the loader said, or null. */
  detail: string | null;
  /** The button that shows `detail`. */
  detailLabel: 'Supported formats' | 'What to try';
}

/** Characters kept from the start and the end of a long file name. */
const NAME_HEAD = 24;
const NAME_TAIL = 28;

/** `text` with its middle replaced by an ellipsis when it is longer than head + tail + 1. */
export function middleEllipsis(text: string, head: number, tail: number): string {
  return text.length <= head + tail + 1 ? text : `${text.slice(0, head)}…${text.slice(text.length - tail)}`;
}

/**
 * Direction controls: embeddings and overrides (U+202A to U+202E), isolates
 * (U+2066 to U+2069) and the two marks (U+200E, U+200F). In a file name they
 * can turn the app's own sentence around ("a\u202Egpj.exe.txt" reads as a
 * .jpg); each is shown as U+FFFD instead, so the name reads as stored.
 */
const DIRECTION_CONTROLS = /[\u202A-\u202E\u2066-\u2069\u200E\u200F]/g;

const visible = (text: string): string => text.replace(DIRECTION_CONTROLS, '\uFFFD');

export function slideProblem(rawName: string | null, message: string): SlideProblem {
  const name = rawName === null ? null : visible(rawName);
  const said = visible(message).trim();
  const named = name !== null && said.includes(name);
  const text = name !== null && !named ? `Could not open ${name}. ${said}` : said;
  const at = name === null ? -1 : text.indexOf(name);
  // The first sentence that ends after the name (dots inside the name do not
  // count); with "Could not open …" in front, the loader's first sentence too.
  const from = name === null ? 0 : named ? at + name.length : at + name.length + 2;
  const stop = /\.(?=\s)|\n\n/.exec(text.slice(from));
  const cut = stop ? from + stop.index + (stop[0] === '.' ? 1 : 0) : text.length;
  const summary = text.slice(0, cut);
  const detail = text.slice(cut).trim() || null;
  return {
    name,
    before: at < 0 ? summary : summary.slice(0, at),
    shownName: at < 0 || name === null ? '' : middleEllipsis(name, NAME_HEAD, NAME_TAIL),
    after: at < 0 || name === null ? '' : summary.slice(at + name.length),
    detail,
    detailLabel: /not a supported slide/.test(summary) ? 'Supported formats' : 'What to try',
  };
}
