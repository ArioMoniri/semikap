// Which OpenSeadragon drawer the slide view uses (#285).
//
// OpenSeadragon 6 draws with WebGL by default and copies the WebGL canvas
// into a 2D canvas on every frame. Where WebGL runs on the CPU (no GPU, a
// virtual machine or remote desktop, or a GPU the browser blocks), that copy
// alone takes 50 ms or more per frame and the page stalls while zooming. The
// 2D canvas drawer is then much faster, so it is used whenever WebGL is
// missing or software-rendered.

const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|software|basic render|mesa offscreen/i;

/** 'canvas' for a software or missing WebGL renderer, else OSD's default. */
export function drawerForRenderer(renderer: string | null): 'canvas' | undefined {
  if (renderer === null) return 'canvas';
  return SOFTWARE_RENDERER.test(renderer) ? 'canvas' : undefined;
}

/** The WebGL renderer's name, or null when WebGL is not available. */
export function webglRendererName(): string | null {
  try {
    const canvas = document.createElement('canvas');
    const gl = (canvas.getContext('webgl2') ?? canvas.getContext('webgl')) as WebGLRenderingContext | null;
    if (!gl) return null;
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return name;
  } catch {
    return null;
  }
}
