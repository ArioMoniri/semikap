import { useMemo } from 'react';
import { parseReleaseNotes, type Inline } from '../lib/ui/release-notes';
import { ExternalLink } from './ExternalLink';

function Inlines({ parts }: { parts: Inline[] }) {
  return (
    <>
      {parts.map((p, i) =>
        p.kind === 'strong' ? (
          <strong key={i} className="font-medium text-fg">
            {p.text}
          </strong>
        ) : p.kind === 'code' ? (
          <code key={i} className="rounded-sm bg-raised px-1 font-mono text-[0.95em] text-fg">
            {p.text}
          </code>
        ) : p.kind === 'link' ? (
          <ExternalLink
            key={i}
            href={p.href}
            className="text-accent underline-offset-2 hover:underline"
          >
            {p.text}
          </ExternalLink>
        ) : (
          <span key={i}>{p.text}</span>
        )
      )}
    </>
  );
}

/**
 * The release's notes as written (src/lib/ui/release-notes.ts): headings,
 * paragraphs and lists, with bold, code and links. Never HTML.
 */
export function ReleaseNotes({ markdown, className }: { markdown: string; className?: string }) {
  const blocks = useMemo(() => parseReleaseNotes(markdown), [markdown]);
  if (!blocks.length) return null;
  return (
    <div className={className}>
      {blocks.map((b, i) =>
        b.kind === 'heading' ? (
          <h4 key={i} className="mt-3 text-body-sm font-medium text-fg first:mt-0">
            <Inlines parts={b.inline} />
          </h4>
        ) : b.kind === 'list' ? (
          <ul key={i} className="mt-1 list-disc space-y-0.5 pl-5">
            {b.items.map((item, j) => (
              <li key={j}>
                <Inlines parts={item} />
              </li>
            ))}
          </ul>
        ) : (
          <p key={i} className="mt-1 first:mt-0">
            <Inlines parts={b.inline} />
          </p>
        )
      )}
    </div>
  );
}
