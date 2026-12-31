/**
 * Cell markers drawn by the GPU (#369): draws a layer's points into a WebGL2
 * canvas as instanced markers, one instance per cell. It runs in the cell
 * worker (workers/cell-markers.worker.ts) on the viewer's OffscreenCanvas,
 * so making the context, compiling, uploading, drawing and a software
 * compositor's read-back of each frame are all off the main thread.
 *
 * - A layer's points are uploaded once, in bucket order (cell-markers.ts),
 *   a slice per animation frame so no frame spends long on the copy.
 * - Each frame sets the view transform and draws the runs of buckets in
 *   view: the main thread's cost per frame does not grow with the number
 *   of cells.
 * - Markers look as the 2D layer draws them: an outline of the layer's
 *   marker shape (circle, square, diamond, triangle, cross) in its colour over a
 *   dark edge, upright on screen whatever the view's turn or mirror.
 * - Level of detail (cellLod): with more cells in view than one per
 *   DOT_AREA_PX screen pixels they are 2-pixel dots, one vertex each; with
 *   more than DOTS_UP_TO, the layer's count texture is drawn instead, one
 *   quad for the whole layer, so the GPU's work is bounded too. A screen
 *   pixel is coloured where the bin under it, of the pyramid level whose
 *   bins are one to two screen pixels across, holds a cell.
 * - A class index per cell picks the colour from the layer's palette
 *   (markers and dots; counts are drawn in the layer's colour).
 *
 * {@link createCellRenderer} returns null where WebGL2 cannot start; the
 * viewer then draws the points with the 2D layer.
 */
import { cellLod, markerUniforms, pointsInView, runTotal, visibleRuns, type CellLod, type CellPart } from './cell-markers';
import { parseHex } from './overlay';
import type { Marker } from './vector-layer';
import { viewRect } from './vector-layer';
import { applyAffine, invertAffine, type Affine } from './view-transform';

/** Point marker radius, CSS pixels (as the 2D layer). */
const RADIUS = 4;
/** Outline width, CSS pixels; the dark edge is one pixel wider on each side. */
const LINE = 2;
/** Points uploaded per step while a layer is new. */
const UPLOAD_SLICE = 32_768;
/** Count texture rows uploaded per step. */
const ROW_SLICE = 64;
/** Main-thread time an animation frame may spend uploading, ms. */
const UPLOAD_BUDGET_MS = 4;
/** Classes a palette holds. */
const MAX_CLASSES = 16;
/** Opacity of a layer drawn from its counts (as the 2D layer's density cells). */
const COUNT_ALPHA = 0.55;

const MARKER_CODE: Record<Marker, number> = { circle: 0, square: 1, diamond: 2, triangle: 3, cross: 4 };

/** Shared by both programs: level-0 → screen through the split view transform, then to clip space. */
const PLACE = `
uniform vec2 origin;
uniform vec2 originScreen;
uniform mat2 linear;
uniform vec2 viewSize;
vec4 clip(vec2 s) {
  return vec4(s.x / viewSize.x * 2.0 - 1.0, 1.0 - s.y / viewSize.y * 2.0, 0.0, 1.0);
}
vec2 place(vec2 level0) {
  return linear * (level0 - origin) + originScreen;
}`;

const MARKER_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec2 corner;
layout(location = 1) in vec2 pos;
layout(location = 2) in float cls;
${PLACE}
uniform float half_;
uniform float dot_;
out vec2 local;
flat out int klass;
void main() {
  vec2 off = dot_ > 0.5 ? vec2(0.0) : corner * half_;
  local = off;
  klass = int(cls);
  gl_Position = clip(place(pos) + off);
  gl_PointSize = 2.0 * dot_;
}`;

const MARKER_FRAGMENT = `#version 300 es
precision highp float;
in vec2 local;
flat in int klass;
uniform vec3 palette[${MAX_CLASSES}];
uniform int marker;
uniform float radius;
uniform float line;
uniform float dot_;
out vec4 colour;
float shape(vec2 p) {
  if (marker == 0) return length(p) - radius;
  if (marker == 1) return max(abs(p.x), abs(p.y)) - radius;
  float t = radius * 1.3;
  if (marker == 2) return (abs(p.x) + abs(p.y) - t) * 0.70710678;
  // Cross (#287 PV3's Excluded marker): the two diagonals of the radius square, as the 2D layer draws it.
  if (marker == 4) return max(min(abs(p.x - p.y), abs(p.x + p.y)) * 0.70710678, max(abs(p.x), abs(p.y)) - radius);
  // Triangle, point up: (0, -t), (t, 0.75t), (-t, 0.75t).
  vec2 n = vec2(1.75, -1.0) / 2.01556444;
  float right = dot(p - vec2(0.0, -t), n);
  float left = dot(p - vec2(0.0, -t), vec2(-n.x, n.y));
  return max(max(right, left), p.y - 0.75 * t);
}
void main() {
  vec3 c = palette[klass];
  if (dot_ > 0.5) {
    colour = vec4(c, 1.0);
    return;
  }
  float d = abs(shape(local));
  if (d <= line * 0.5) colour = vec4(c, 1.0);
  else if (d <= line * 0.5 + 1.0) colour = vec4(0.0, 0.0, 0.0, 0.6);
  else discard;
}`;

const COUNT_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec2 corner;
${PLACE}
uniform vec4 extent;
out vec2 uv;
void main() {
  uv = corner * 0.5 + 0.5;
  gl_Position = clip(place(extent.xy + uv * extent.zw));
}`;

const COUNT_FRAGMENT = `#version 300 es
precision highp float;
in vec2 uv;
uniform sampler2D counts;
uniform vec3 colour_;
uniform float alpha;
out vec4 colour;
void main() {
  // The level whose bins are at least a screen pixel across, so every bin
  // holds a pixel centre and no cell falls between two samples.
  vec2 t = uv * vec2(textureSize(counts, 0));
  float rho = max(length(dFdx(t)), length(dFdy(t)));
  float lod = max(0.0, ceil(log2(max(rho, 1e-6))));
  if (textureLod(counts, uv, lod).r <= 0.0) discard;
  colour = vec4(colour_, alpha);
}`;

/** A frame callback: the worker's own where it has one. */
const nextFrame = (fn: () => void): number =>
  typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : (setTimeout(fn, 16) as unknown as number);
const cancelFrame = (id: number): void => (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame(id) : clearTimeout(id));

/** A layer's style on the GPU. */
export interface CellStyle {
  /** "#rrggbb": the colour of class 0. */
  color: string;
  marker: Marker;
  /** "#rrggbb" per class index, when cells carry classes; class 0 is `color` when not given. */
  palette?: readonly string[];
}

/** What one frame drew, for the viewer's state and the tests. */
export interface CellFrame {
  /** Main-thread time spent on the frame's drawing, ms. */
  ms: number;
  /** Cells in the buckets in view (what the GPU is given, markers and dots). */
  drawn: number;
  /** About how many cells are in the view itself, which sets the level of detail. */
  inView: number;
  lod: CellLod;
}

export interface CellRenderer {
  setLayer(key: string, cells: CellPart | null, style?: CellStyle): void;
  setVisible(key: string, visible: boolean): void;
  /** Layers still being uploaded. */
  uploading(): boolean;
  /** Draw every shown layer for the view: level-0 → CSS px `m`, a viewer of w × h CSS px and bw × bh device px. */
  draw(m: Affine, w: number, h: number, bw: number, bh: number): CellFrame;
  destroy(): void;
}

interface GpuLayer {
  cells: CellPart;
  style: CellStyle;
  visible: boolean;
  vao: WebGLVertexArrayObject;
  pos: WebGLBuffer;
  cls: WebGLBuffer | null;
  counts: WebGLTexture;
  /** Points uploaded so far, then the count levels (and rows of the level being uploaded); the layer is drawn once all are. */
  uploaded: number;
  levelsUploaded: number;
  rowsUploaded: number;
  palette: Float32Array;
  colour: [number, number, number];
}

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  return s;
}

/** Start linking a program. Its status is read only once the compiler says it is done (see `ready`). */
function link(gl: WebGL2RenderingContext, vs: string, fs: string): { program: WebGLProgram; shaders: WebGLShader[] } {
  const program = gl.createProgram();
  const shaders = [compile(gl, gl.VERTEX_SHADER, vs), compile(gl, gl.FRAGMENT_SHADER, fs)];
  for (const sh of shaders) gl.attachShader(program, sh);
  gl.linkProgram(program);
  return { program, shaders };
}

const rgb = (hex: string): [number, number, number] => {
  const [r, g, b] = parseHex(hex);
  return [r / 255, g / 255, b / 255];
};

function paletteOf(style: CellStyle): Float32Array {
  const out = new Float32Array(MAX_CLASSES * 3);
  const colours = style.palette && style.palette.length > 0 ? style.palette : [style.color];
  for (let i = 0; i < MAX_CLASSES; i++) out.set(rgb(colours[Math.min(i, colours.length - 1)]!), 3 * i);
  return out;
}

const done = (l: GpuLayer) => l.uploaded >= l.cells.points.xy.length >> 1 && l.levelsUploaded >= l.cells.counts.levels.length;

/** What the viewer is told: every layer is on the GPU; or the GPU cannot draw them after all. */
export interface CellEvents {
  uploaded(): void;
  failed(): void;
}

/**
 * Cell markers on a canvas, or null where WebGL2 does not start.
 *
 * The shaders compile in the background where the browser can
 * (KHR_parallel_shader_compile). `events.failed` is called if they do not
 * link, and the viewer then draws the points in 2D. `events.uploaded` is
 * called when every layer set so far is on the GPU.
 */
export function createCellRenderer(canvas: OffscreenCanvas | HTMLCanvasElement, events: CellEvents): CellRenderer | null {
  // preserveDrawingBuffer: the canvas keeps its markers between frames that
  // do not redraw it, and the view's screenshot can copy it at any time.
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true }) as WebGL2RenderingContext | null;
  if (!gl) return null;
  const parallel = gl.getExtension('KHR_parallel_shader_compile') as { COMPLETION_STATUS_KHR: number } | null;
  const marker = link(gl, MARKER_VERTEX, MARKER_FRAGMENT);
  const count = link(gl, COUNT_VERTEX, COUNT_FRAGMENT);
  const mp = marker.program;
  const cp = count.program;
  const PLACE_U = ['origin', 'originScreen', 'linear', 'viewSize'];
  let mu: Record<string, WebGLUniformLocation | null> = {};
  let cu: Record<string, WebGLUniformLocation | null> = {};
  /** 'compiling' until both programs have linked. */
  let state: 'compiling' | 'ready' | 'failed' = 'compiling';
  const uniforms = (p: WebGLProgram, names: string[]) => Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(p, n)]));
  /** Check the programs once the compiler is done with them; true when it is. */
  const settle = (): boolean => {
    if (state !== 'compiling') return true;
    if (parallel && ![mp, cp].every((p) => gl.getProgramParameter(p, parallel.COMPLETION_STATUS_KHR))) return false;
    if (gl.getProgramParameter(mp, gl.LINK_STATUS) && gl.getProgramParameter(cp, gl.LINK_STATUS)) {
      mu = uniforms(mp, [...PLACE_U, 'half_', 'dot_', 'palette', 'marker', 'radius', 'line']);
      cu = uniforms(cp, [...PLACE_U, 'extent', 'counts', 'colour_', 'alpha']);
      state = 'ready';
    } else {
      state = 'failed';
      events.failed();
    }
    for (const sh of [...marker.shaders, ...count.shaders]) gl.deleteShader(sh);
    return true;
  };

  const corners = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, corners);
  gl.bufferData(gl.ARRAY_BUFFER, Float32Array.from([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  // The count quad's own vertex array: just the corners.
  const quad = gl.createVertexArray();
  gl.bindVertexArray(quad);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);

  const layers = new Map<string, GpuLayer>();
  let uploadFrame = 0;
  let destroyed = false;

  const uploadStep = () => {
    uploadFrame = 0;
    if (destroyed || state === 'failed') return;
    if (!settle()) {
      uploadFrame = nextFrame(uploadStep);
      return;
    }
    // settle() may have found the programs did not link.
    if (state !== 'ready') return;
    const deadline = performance.now() + UPLOAD_BUDGET_MS;
    let pending = false;
    for (const l of layers.values()) {
      const { points, counts } = l.cells;
      const n = points.xy.length >> 1;
      while (l.uploaded < n && performance.now() < deadline) {
        const end = Math.min(n, l.uploaded + UPLOAD_SLICE);
        gl.bindBuffer(gl.ARRAY_BUFFER, l.pos);
        gl.bufferSubData(gl.ARRAY_BUFFER, l.uploaded * 8, points.xy, l.uploaded * 2, (end - l.uploaded) * 2);
        if (l.cls && points.classes) {
          gl.bindBuffer(gl.ARRAY_BUFFER, l.cls);
          gl.bufferSubData(gl.ARRAY_BUFFER, l.uploaded, points.classes, l.uploaded, end - l.uploaded);
        }
        l.uploaded = end;
      }
      while (l.uploaded >= n && l.levelsUploaded < counts.levels.length && performance.now() < deadline) {
        const lv = counts.levels[l.levelsUploaded]!;
        const rows = Math.min(ROW_SLICE, lv.height - l.rowsUploaded);
        gl.bindTexture(gl.TEXTURE_2D, l.counts);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texSubImage2D(gl.TEXTURE_2D, l.levelsUploaded, 0, l.rowsUploaded, lv.width, rows, gl.RED, gl.UNSIGNED_BYTE, lv.counts, l.rowsUploaded * lv.width);
        l.rowsUploaded += rows;
        if (l.rowsUploaded >= lv.height) {
          l.levelsUploaded++;
          l.rowsUploaded = 0;
        }
      }
      if (!done(l)) pending = true;
    }
    if (pending) uploadFrame = nextFrame(uploadStep);
    else events.uploaded();
  };

  const free = (l: GpuLayer) => {
    gl.deleteVertexArray(l.vao);
    gl.deleteBuffer(l.pos);
    if (l.cls) gl.deleteBuffer(l.cls);
    gl.deleteTexture(l.counts);
  };

  const setPlace = (u: Record<string, WebGLUniformLocation | null>, m: Affine, w: number, h: number) => {
    const centre = applyAffine(invertAffine(m), w / 2, h / 2);
    const p = markerUniforms(m, centre);
    gl.uniform2f(u.origin!, p.origin[0], p.origin[1]);
    gl.uniform2f(u.originScreen!, p.originScreen[0], p.originScreen[1]);
    gl.uniformMatrix2fv(u.linear!, false, p.linear);
    gl.uniform2f(u.viewSize!, w, h);
  };

  return {
    setLayer(key, cells, style) {
      const prev = layers.get(key);
      if (prev) free(prev);
      layers.delete(key);
      if (!cells) return;
      const s = style ?? prev?.style;
      if (!s) throw new Error('A new cell layer needs a style.');
      const { points, counts } = cells;
      const n = points.xy.length >> 1;
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, corners);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      const pos = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, pos);
      gl.bufferData(gl.ARRAY_BUFFER, Math.max(8, n * 8), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
      let cls: WebGLBuffer | null = null;
      if (points.classes) {
        cls = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, cls);
        gl.bufferData(gl.ARRAY_BUFFER, Math.max(1, n), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(2);
        gl.vertexAttribPointer(2, 1, gl.UNSIGNED_BYTE, false, 0, 0);
      } else {
        gl.disableVertexAttribArray(2);
        gl.vertexAttrib1f(2, 0);
      }
      gl.bindVertexArray(null);
      // The count pyramid as a mipmapped texture: storage now, levels uploaded in steps.
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      const base = counts.levels[0]!;
      gl.texStorage2D(gl.TEXTURE_2D, counts.levels.length, gl.R8, base.width, base.height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      layers.set(key, { cells, style: s, visible: prev?.visible ?? true, vao, pos, cls, counts: tex, uploaded: 0, levelsUploaded: 0, rowsUploaded: 0, palette: paletteOf(s), colour: rgb(s.color) });
      if (!uploadFrame) uploadFrame = nextFrame(uploadStep);
    },
    setVisible(key, visible) {
      const l = layers.get(key);
      if (l) l.visible = visible;
    },
    uploading() {
      if (state === 'failed') return false;
      for (const l of layers.values()) if (!done(l)) return true;
      return false;
    },
    draw(m, w, h, bw, bh) {
      const t0 = performance.now();
      if (canvas.width !== bw || canvas.height !== bh) {
        canvas.width = bw;
        canvas.height = bh;
      }
      gl.viewport(0, 0, bw, bh);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const shown = state === 'ready' ? [...layers.values()].filter((l) => l.visible && done(l) && l.uploaded > 0) : [];
      const rect = viewRect(m, w, h, RADIUS * 1.3 + LINE + 1);
      const runsOf = shown.map((l) => visibleRuns(l.cells.points, rect));
      const drawn = runsOf.reduce((n, r) => n + runTotal(r), 0);
      const inView = shown.reduce((n, l) => n + pointsInView(l.cells.points, rect), 0);
      const lod = cellLod(inView, w, h);
      if (shown.length > 0) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      }
      if (shown.length > 0 && lod === 'counts') {
        gl.useProgram(cp);
        setPlace(cu, m, w, h);
        gl.uniform1i(cu.counts!, 0);
        gl.uniform1f(cu.alpha!, COUNT_ALPHA);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindVertexArray(quad);
        for (const l of shown) {
          const c = l.cells.counts;
          const base = c.levels[0]!;
          gl.uniform4f(cu.extent!, c.ox, c.oy, base.width * c.bin, base.height * c.bin);
          gl.uniform3f(cu.colour_!, ...l.colour);
          gl.bindTexture(gl.TEXTURE_2D, l.counts);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
      } else if (shown.length > 0) {
        const dots = lod === 'dots';
        gl.useProgram(mp);
        setPlace(mu, m, w, h);
        gl.uniform1f(mu.radius!, RADIUS);
        gl.uniform1f(mu.line!, LINE);
        gl.uniform1f(mu.dot_!, dots ? Math.max(1, bw / Math.max(1, w)) : 0);
        gl.uniform1f(mu.half_!, RADIUS * 1.3 + LINE * 0.5 + 1);
        shown.forEach((l, i) => {
          gl.uniform3fv(mu.palette!, l.palette);
          gl.uniform1i(mu.marker!, MARKER_CODE[l.style.marker]);
          gl.bindVertexArray(l.vao);
          // One vertex per dot: the quad's corners are not read.
          if (dots) gl.disableVertexAttribArray(0);
          gl.vertexAttribDivisor(1, dots ? 0 : 1);
          if (l.cls) gl.vertexAttribDivisor(2, dots ? 0 : 1);
          const runs = runsOf[i]!;
          for (let r = 0; r < runs.length; r += 2) {
            const first = runs[r]!;
            const count = runs[r + 1]!;
            // The run's first cell is instance (or vertex) 0: point the per-cell attributes at it.
            gl.bindBuffer(gl.ARRAY_BUFFER, l.pos);
            gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, first * 8);
            if (l.cls) {
              gl.bindBuffer(gl.ARRAY_BUFFER, l.cls);
              gl.vertexAttribPointer(2, 1, gl.UNSIGNED_BYTE, false, 0, first);
            }
            if (dots) gl.drawArrays(gl.POINTS, 0, count);
            else gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
          }
          if (dots) gl.enableVertexAttribArray(0);
        });
      }
      gl.bindVertexArray(null);
      return { ms: performance.now() - t0, drawn, inView: Math.round(inView), lod };
    },
    destroy() {
      destroyed = true;
      if (uploadFrame) cancelFrame(uploadFrame);
      for (const l of layers.values()) free(l);
      layers.clear();
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}
