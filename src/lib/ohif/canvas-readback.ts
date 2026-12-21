/**
 * A small copy of the viewer's canvas, read without making the page wait
 * for the viewer's drawing (#240).
 *
 * Reading a canvas back at once (getImageData, drawImage onto a canvas the
 * page reads, createImageBitmap with a size) makes the page's task wait
 * until the graphics process has finished every frame the viewer asked
 * for. With software graphics on a busy machine (CI) that took 200 ms. Here
 * the copy is made on the graphics side: the canvas is uploaded to a WebGL 2
 * texture, scaled down by a blit and read into a pixel buffer there, and a
 * fence says when that is done. The page asks the fence in later tasks and
 * only then fetches the few kilobytes. Null where WebGL 2 is not there (the
 * caller reads the canvas as before).
 */

/** How long to wait for the graphics side before giving up on a copy (the caller then reads it as before). */
const FENCE_TIMEOUT_MS = 5_000;

type Gl = WebGL2RenderingContext;

export interface CanvasReader {
  /** The canvas's pixels at w × h, RGBA; null when this copy failed (context lost, timeout). */
  read(source: TexImageSource, w: number, h: number): Promise<Uint8Array | null>;
}

export function createCanvasReader(
  makeCanvas: (w: number, h: number) => { getContext(kind: 'webgl2', opts?: WebGLContextAttributes): unknown } | null,
  wait: () => Promise<void>
): CanvasReader | null {
  let gl: Gl | null = null;
  try {
    const c = makeCanvas(1, 1);
    const ctx = c?.getContext('webgl2', { alpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false });
    if (ctx && typeof (ctx as Gl).fenceSync === 'function' && typeof (ctx as Gl).getBufferSubData === 'function') gl = ctx as Gl;
  } catch {
    gl = null;
  }
  if (!gl) return null;
  const g = gl;
  const texture = g.createTexture();
  const src = g.createFramebuffer();
  const dst = g.createFramebuffer();
  const small = g.createRenderbuffer();
  const buffer = g.createBuffer();
  let size = [0, 0];
  let busy = false;

  return {
    async read(source, w, h) {
      if (busy || g.isContextLost()) return null;
      busy = true;
      try {
        g.bindTexture(g.TEXTURE_2D, texture);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
        // The canvas as it is: a copy on the graphics side, not a read on the page.
        g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, source);
        g.bindFramebuffer(g.READ_FRAMEBUFFER, src);
        g.framebufferTexture2D(g.READ_FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, texture, 0);
        if (size[0] !== w || size[1] !== h) {
          g.bindRenderbuffer(g.RENDERBUFFER, small);
          g.renderbufferStorage(g.RENDERBUFFER, g.RGBA8, w, h);
          g.bindFramebuffer(g.DRAW_FRAMEBUFFER, dst);
          g.framebufferRenderbuffer(g.DRAW_FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.RENDERBUFFER, small);
          g.bindBuffer(g.PIXEL_PACK_BUFFER, buffer);
          g.bufferData(g.PIXEL_PACK_BUFFER, w * h * 4, g.STREAM_READ);
          size = [w, h];
        }
        g.bindFramebuffer(g.DRAW_FRAMEBUFFER, dst);
        if (g.checkFramebufferStatus(g.READ_FRAMEBUFFER) !== g.FRAMEBUFFER_COMPLETE) return null;
        const sw = (source as { width: number }).width;
        const sh = (source as { height: number }).height;
        g.blitFramebuffer(0, 0, sw, sh, 0, 0, w, h, g.COLOR_BUFFER_BIT, g.LINEAR);
        g.bindFramebuffer(g.READ_FRAMEBUFFER, dst);
        g.bindBuffer(g.PIXEL_PACK_BUFFER, buffer);
        // Into the buffer (an offset): the page does not wait for it.
        g.readPixels(0, 0, w, h, g.RGBA, g.UNSIGNED_BYTE, 0);
        const fence = g.fenceSync(g.SYNC_GPU_COMMANDS_COMPLETE, 0);
        g.flush();
        if (!fence) return null;
        try {
          const until = Date.now() + FENCE_TIMEOUT_MS;
          while (g.getSyncParameter(fence, g.SYNC_STATUS) !== g.SIGNALED) {
            if (g.isContextLost() || Date.now() > until) return null;
            await wait();
          }
        } finally {
          g.deleteSync(fence);
        }
        const out = new Uint8Array(w * h * 4);
        g.bindBuffer(g.PIXEL_PACK_BUFFER, buffer);
        g.getBufferSubData(g.PIXEL_PACK_BUFFER, 0, out);
        return out;
      } catch {
        return null;
      } finally {
        g.bindBuffer(g.PIXEL_PACK_BUFFER, null);
        g.bindFramebuffer(g.FRAMEBUFFER, null);
        busy = false;
      }
    },
  };
}
