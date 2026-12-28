/**
 * Release notes, as the release writes them (markdown in latest.json), read
 * into a few plain blocks for the update page: headings, paragraphs, lists,
 * and inside them bold, code and https links. Never HTML: HTML lines and
 * tables are dropped, and any other markup stays text. Pure, unit-tested in
 * tests/release-notes.test.ts; drawn by src/components/ReleaseNotes.tsx.
 */

export type Inline =
  | { kind: 'text'; text: string }
  | { kind: 'strong'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'link'; text: string; href: string };

export type Block =
  | { kind: 'heading'; inline: Inline[] }
  | { kind: 'paragraph'; inline: Inline[] }
  | { kind: 'list'; items: Inline[][] };

const TOKEN = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g;

function inline(text: string): Inline[] {
  const out: Inline[] = [];
  const push = (part: Inline) => out.push(part);
  let at = 0;
  for (const m of text.matchAll(TOKEN)) {
    const i = m.index ?? 0;
    if (i > at) push({ kind: 'text', text: text.slice(at, i) });
    if (m[1] !== undefined) push({ kind: 'strong', text: m[1] });
    else if (m[2] !== undefined) push({ kind: 'code', text: m[2] });
    else if (/^https:\/\/[^\s"'<>]+$/i.test(m[4] ?? ''))
      push({ kind: 'link', text: m[3]!, href: m[4]! });
    else push({ kind: 'text', text: m[3]! });
    at = i + m[0].length;
  }
  if (at < text.length) push({ kind: 'text', text: text.slice(at) });
  return out;
}

export function parseReleaseNotes(markdown: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let list: string[] | null = null;
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: 'paragraph', inline: inline(paragraph.join(' ')) });
    if (list?.length) blocks.push({ kind: 'list', items: list.map(inline) });
    paragraph = [];
    list = null;
  };
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trim();
    // Tables and HTML are not shown.
    if (/^\|/.test(line) || /^<\/?[A-Za-z!]/.test(line)) continue;
    if (!line) {
      flush();
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: 'heading', inline: inline(heading[1]!.replace(/\s*#+$/, '')) });
      continue;
    }
    const item = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) {
      if (paragraph.length) flush();
      (list ??= []).push(item[1]!);
      continue;
    }
    if (list) {
      // A wrapped list item.
      list[list.length - 1] += ` ${line}`;
      continue;
    }
    paragraph.push(line);
  }
  flush();
  return blocks;
}
