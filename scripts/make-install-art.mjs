// The install page's small art (site/install.html), drawn here so it can be rebuilt:
//   site/anim/check.json           the "installed" check badge as a Lottie, 20 x 20 at 60 fps, 16 frames:
//                                  the disc grows from 80 % and fades in (frames 0-9, ease-out), then the tick
//                                  draws (frames 4-15). Its layers carry classes (disc, tick) so the page's CSS
//                                  gives them the theme's colours.
//   site/img/install-step-1..3.svg the still steps shown instead of the animation when less motion is asked for.
//
//   node scripts/make-install-art.mjs
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const site = join(dirname(fileURLToPath(import.meta.url)), '..', 'site');

// ---- the check badge ----
const tr = { ty: 'tr', p: { a: 0, k: [0, 0] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 }, sk: { a: 0, k: 0 }, sa: { a: 0, k: 0 } };
const eo = { i: { x: [0.22], y: [1] }, o: { x: [0.36], y: [0] } };
const eo3 = { i: { x: [0.22, 0.22, 0.22], y: [1, 1, 1] }, o: { x: [0.36, 0.36, 0.36], y: [0, 0, 0] } };
const still = (v) => ({ a: 0, k: v });
const ks = (extra = {}) => ({ o: still(100), r: still(0), p: still([10, 10, 0]), a: still([10, 10, 0]), s: still([100, 100, 100]), ...extra });
const disc = {
  ddd: 0, ind: 1, ty: 4, nm: 'disc', cl: 'disc', sr: 1, ao: 0, ip: 0, op: 16, st: 0, bm: 0,
  ks: ks({ o: { a: 1, k: [{ t: 0, s: [0], ...eo }, { t: 6, s: [100] }] }, s: { a: 1, k: [{ t: 0, s: [80, 80, 100], ...eo3 }, { t: 9, s: [100, 100, 100] }] } }),
  shapes: [{ ty: 'gr', nm: 'disc', it: [{ ty: 'el', p: still([10, 10]), s: still([20, 20]), d: 1, nm: 'e' }, { ty: 'fl', c: still([0.122, 0.384, 0.816, 1]), o: still(100), r: 1, nm: 'fill' }, tr] }],
};
const tick = {
  ddd: 0, ind: 2, ty: 4, nm: 'tick', cl: 'tick', sr: 1, ao: 0, ip: 0, op: 16, st: 0, bm: 0, ks: ks(),
  shapes: [{ ty: 'gr', nm: 'tick', it: [
    { ty: 'sh', nm: 'p', ks: still({ i: [[0, 0], [0, 0], [0, 0]], o: [[0, 0], [0, 0], [0, 0]], v: [[5.6, 10.4], [8.6, 13.3], [14.4, 7]], c: false }) },
    { ty: 'st', c: still([1, 1, 1, 1]), o: still(100), w: still(2), lc: 2, lj: 2, ml: 4, nm: 'stroke' },
    { ty: 'tm', s: still(0), e: { a: 1, k: [{ t: 4, s: [0], ...eo }, { t: 15, s: [100] }] }, o: still(0), m: 1, nm: 'trim' },
    tr] }],
};
// Lottie draws the first layer on top: tick above disc.
writeFileSync(join(site, 'anim', 'check.json'), JSON.stringify({ v: '5.7.4', fr: 60, ip: 0, op: 16, w: 20, h: 20, nm: 'TAMIAS installed check', ddd: 0, assets: [], layers: [tick, disc] }));

// ---- the still steps: the Tamias icon, the folder and the check, in the light colours ----
const iconInner = '<rect x="100" y="100" width="824" height="824" rx="185" fill="#0B1D3A"/><g transform="translate(182.4 178.28) scale(2.57)"><path fill="#4B9BFF" d="M80 32H176A48 48 0 0 1 224 80V88A8 8 0 0 1 216 96H40A8 8 0 0 1 32 88V80A48 48 0 0 1 80 32Z"/><path fill="#4B9BFF" d="M40 118H117V171A11 11 0 0 0 139 171V118H216A8 8 0 0 1 224 126V176A48 48 0 0 1 176 224H80A48 48 0 0 1 32 176V126A8 8 0 0 1 40 118Z"/></g>';
const icon = (cx, cy, size) => `<svg x="${cx - size / 2}" y="${cy - size / 2}" width="${size}" height="${size}" viewBox="0 0 1024 1024">${iconInner}</svg>`;
const back = '<path fill="#6E84A6" d="M4 22a8 8 0 0 1 8-8h34a6 6 0 0 1 4.2 1.8L56.5 22H116a8 8 0 0 1 8 8v70a8 8 0 0 1-8 8H12a8 8 0 0 1-8-8Z"/>';
const flapR = (dy) => `<rect fill="#F4F6FA" x="12" y="${27 + dy}" width="104" height="44" rx="3"/>`;
const frontR = (open) => `<g transform="translate(64 108) scale(${1 + 0.03 * open} ${1 - 0.26 * open}) translate(-64 -108)"><rect fill="#7B91B3" x="4" y="28" width="120" height="80" rx="7"/><g fill="#5A7095"><rect x="51.5" y="54.5" width="11" height="11" rx="2.5"/><rect x="65.5" y="54.5" width="11" height="11" rx="2.5"/><rect x="51.5" y="68.5" width="11" height="11" rx="2.5"/><rect x="65.5" y="68.5" width="11" height="11" rx="2.5"/></g></g>`;
const folder = (cx, cy, size, open = 0) => `<svg x="${cx - size / 2}" y="${cy - size / 2}" width="${size}" height="${size}" viewBox="0 0 128 128" overflow="visible">${back}${flapR(-3 * open)}${frontR(open)}</svg>`;
const ringF = (cx, cy, size) => `<svg x="${cx - size / 2}" y="${cy - size / 2}" width="${size}" height="${size}" viewBox="0 0 128 128" overflow="visible"><path d="M-1 22a13 13 0 0 1 13-13h34a6 6 0 0 1 4.2 1.8L58.5 17H116a13 13 0 0 1 13 13v70a13 13 0 0 1-13 13H12a13 13 0 0 1-13-13Z" fill="none" stroke="#1F62D0" stroke-width="2.4"/></svg>`;
const frame = (body) => `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="140" viewBox="0 0 240 140"><rect width="240" height="140" fill="#FFFFFF"/><g stroke="#F0F2F5">${Array.from({ length: 10 }, (_, i) => `<path d="M${i * 24 + 0.5} 0V140"/>`).join('')}${Array.from({ length: 6 }, (_, i) => `<path d="M0 ${i * 24 + 0.5}H240"/>`).join('')}</g>${body}</svg>`;
const dots = (x0, x1, y, c) => `<path d="M${x0} ${y}H${x1}" stroke="${c}" stroke-width="2" stroke-linecap="round" stroke-dasharray="0 6"/>`;
const label = (x, t, c = '#14161F', w = 500) => `<text x="${x}" y="122" font-family="Inter, -apple-system, Helvetica, Arial, sans-serif" font-size="12" font-weight="${w}" fill="${c}" text-anchor="middle">${t}</text>`;
const check = (cx, cy) => `<g transform="translate(${cx} ${cy})"><circle r="11" fill="#1F62D0"/><path d="M-4.8 0.4-1.6 3.6 4.8-3.2" fill="none" stroke="#FFFFFF" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></g>`;
writeFileSync(join(site, 'img', 'install-step-1.svg'), frame(`${icon(64, 64, 64)}${dots(100, 140, 64, '#B9C0CB')}${folder(178, 64, 74)}${label(64, 'Tamias')}${label(178, 'Applications')}`));
writeFileSync(join(site, 'img', 'install-step-2.svg'), frame(`<rect x="38" y="38" width="52" height="52" rx="12" fill="none" stroke="#B9C0CB" stroke-width="1.2" stroke-dasharray="3 3"/>${dots(100, 140, 64, '#1F62D0')}${ringF(178, 64, 74)}${folder(178, 64, 74, 1)}${icon(176, 40, 42)}${label(178, 'Applications', '#1F62D0', 600)}`));
writeFileSync(join(site, 'img', 'install-step-3.svg'), frame(`${folder(120, 62, 84)}${check(152, 34)}${label(120, 'Applications')}`));
