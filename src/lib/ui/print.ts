/**
 * Print a standalone HTML document (the browser's print dialog also offers
 * "Save as PDF"). The document is put in a hidden same-origin iframe, so
 * nothing is opened, uploaded or fetched. The frame stays until the next print.
 */
const FRAME_ID = 'tamias-print-frame';

export function printHtml(html: string): void {
  document.getElementById(FRAME_ID)?.remove();
  const frame = document.createElement('iframe');
  frame.id = FRAME_ID;
  frame.title = 'Report for printing';
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  frame.addEventListener('load', () => frame.contentWindow?.print(), { once: true });
  frame.srcdoc = html;
  document.body.appendChild(frame);
}
