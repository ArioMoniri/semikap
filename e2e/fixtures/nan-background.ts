/**
 * A real image with no value (NaN) outside the body, as body- and skull-stripping tools write
 * it (#218): the mask is the image's own, nothing is drawn. On each axial slice, the air
 * (under -500 HU) reached from the slice's edge is outside the body; the lungs, enclosed by
 * the chest wall, stay inside.
 */

/** 1 outside the body, per slice: air (under -500 HU) reached from the slice's edge, 4-connected. */
export function outsideBody(v: ArrayLike<number>, dims: readonly [number, number, number]): Uint8Array {
  const [nx, ny, nz] = dims;
  const out = new Uint8Array(v.length);
  const stack: number[] = [];
  for (let z = 0; z < nz; z++) {
    const base = z * nx * ny;
    const push = (x: number, y: number) => {
      if (x < 0 || y < 0 || x >= nx || y >= ny) return;
      const i = base + y * nx + x;
      if (out[i] || v[i]! >= -500) return;
      out[i] = 1;
      stack.push(x, y);
    };
    for (let x = 0; x < nx; x++) {
      push(x, 0);
      push(x, ny - 1);
    }
    for (let y = 0; y < ny; y++) {
      push(0, y);
      push(nx - 1, y);
    }
    while (stack.length) {
      const y = stack.pop()!;
      const x = stack.pop()!;
      push(x + 1, y);
      push(x - 1, y);
      push(x, y + 1);
      push(x, y - 1);
    }
  }
  return out;
}

