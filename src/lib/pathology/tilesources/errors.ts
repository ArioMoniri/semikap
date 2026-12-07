/** A slide TAMIAS recognised but cannot open. The message is complete: it
 *  names the format, says what is not supported and what to do. Callers
 *  show it as is. */
export class SlideFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SlideFormatError';
  }
}
