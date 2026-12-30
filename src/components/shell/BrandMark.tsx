/**
 * The TAMIAS mark (Split T): a rounded tile with a T cut into it, a header
 * over a body whose split stops short of the base. This is the small-size cut
 * (wider gaps) because the shell shows it at 16 to 32 px. Masters and usage
 * rules: docs/design/logo/.
 *
 * Decorative: it sits next to the word TAMIAS, so screen readers skip it. It
 * paints in currentColor, so a text colour class sets its colour.
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="32 32 192 192" aria-hidden="true" focusable="false" className={className} fill="currentColor">
      <path d="M80 32H176A48 48 0 0 1 224 80V86A10 10 0 0 1 214 96H42A10 10 0 0 1 32 86V80A48 48 0 0 1 80 32Z" />
      <path d="M42 128H112V162A16 16 0 0 0 144 162V128H214A10 10 0 0 1 224 138V176A48 48 0 0 1 176 224H80A48 48 0 0 1 32 176V138A10 10 0 0 1 42 128Z" />
    </svg>
  );
}
