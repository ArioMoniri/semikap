/**
 * A small ICC v2 RGB display profile (matrix and tone curves), written here
 * so no profile file has to be committed. Its primaries are the published
 * Adobe RGB (1998) primaries, adapted to D50 as the ICC PCS needs, with a
 * 2.2 tone curve: a wide-gamut space, so converting the example slide from it
 * to sRGB visibly changes the colours. The tests use it as a slide's
 * embedded profile; it is not any scanner's profile.
 */

const D50 = [0.9642, 1.0, 0.8249];
/** Adobe RGB (1998) red, green and blue colorants, Bradford-adapted to D50. */
const COLORANTS: Record<'rXYZ' | 'gXYZ' | 'bXYZ', number[]> = {
  rXYZ: [0.60974, 0.31111, 0.01947],
  gXYZ: [0.20528, 0.62567, 0.06087],
  bXYZ: [0.14919, 0.06322, 0.74457],
};

export const TEST_PROFILE_DESCRIPTION = 'TAMIAS test profile, wide-gamut primaries, gamma 2.2';

export function wideGamutTestProfile(): Uint8Array {
  const sig = (s: string) => [...s].map((c) => c.charCodeAt(0));
  const u32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const s15 = (v: number) => u32(Math.round(v * 65536) >>> 0);
  const xyz = (v: number[]) => [...sig('XYZ '), 0, 0, 0, 0, ...v.flatMap(s15)];
  const text = sig(TEST_PROFILE_DESCRIPTION);
  // textDescriptionType: ASCII, then empty Unicode and ScriptCode parts.
  const desc = [...sig('desc'), 0, 0, 0, 0, ...u32(text.length + 1), ...text, 0, ...u32(0), ...u32(0), 0, 0, 0, ...new Array(67).fill(0)];
  const curve = [...sig('curv'), 0, 0, 0, 0, ...u32(1), 2, 51]; // gamma 2.2 as u8Fixed8 (563 = 0x0233)
  const tags: Array<[string, number[]]> = [
    ['desc', desc],
    ['wtpt', xyz(D50)],
    ['rXYZ', xyz(COLORANTS.rXYZ)],
    ['gXYZ', xyz(COLORANTS.gXYZ)],
    ['bXYZ', xyz(COLORANTS.bXYZ)],
    ['rTRC', curve],
    ['gTRC', curve],
    ['bTRC', curve],
  ];
  const pad4 = (a: number[]) => (a.length % 4 ? [...a, ...new Array(4 - (a.length % 4)).fill(0)] : a);
  let at = 128 + 4 + tags.length * 12;
  const table: number[] = [...u32(tags.length)];
  const data: number[] = [];
  for (const [name, body] of tags) {
    table.push(...sig(name), ...u32(at), ...u32(body.length));
    const padded = pad4(body);
    data.push(...padded);
    at += padded.length;
  }
  const size = 128 + table.length + data.length;
  const header = [
    ...u32(size),
    ...sig('none'),
    0x02, 0x40, 0, 0, // version 2.4
    ...sig('mntr'),
    ...sig('RGB '),
    ...sig('XYZ '),
    0x07, 0xea, 0, 12, 0, 27, 0, 0, 0, 0, 0, 0, // 2026-12-27
    ...sig('acsp'),
    ...sig('APPL'),
    ...u32(0), // flags
    ...u32(0), // manufacturer
    ...u32(0), // model
    ...u32(0), ...u32(0), // attributes
    ...u32(0), // rendering intent: perceptual
    ...D50.flatMap(s15),
    ...u32(0), // creator
  ];
  while (header.length < 128) header.push(0);
  return Uint8Array.from([...header, ...table, ...data]);
}
