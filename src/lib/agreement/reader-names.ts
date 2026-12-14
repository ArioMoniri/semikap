/**
 * The names readers go by once their masks are compared or fused. A reader
 * mask often comes from a file whose name carries an identifier
 * (`MRN123_reader2.nii.gz`), and a viewer segmentation is often named after
 * that file. Neither is kept: a reader is "Reader 1", "Reader 2", … in the
 * order chosen, or the name the user typed. Those are the names the reader
 * range, the consensus record and every export hold; the masks themselves
 * are identified by their SHA-256 (`maskSha256`). Pure.
 */

/** What the user typed for each chosen reader, in order ('' or absent: none). */
export function readerLabels(typed: ReadonlyArray<string | undefined>): string[] {
  const out: string[] = [];
  typed.forEach((t, i) => {
    const want = (t ?? '').trim() || `Reader ${i + 1}`;
    let name = want;
    for (let n = 2; out.includes(name); n++) name = `${want} (${n})`;
    out.push(name);
  });
  return out;
}
