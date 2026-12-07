import { describe, expect, it } from 'vitest';
// The vendor script is plain Node ESM so it can run before `tsc`; its pure
// helpers are exported for these tests.
import {
  OHIF_BASE,
  buildOhifCsp,
  rebaseCss,
  rebaseWebpackPublicPath,
  rewriteOhifIndexHtml,
  shouldPrune,
} from '../scripts/vendor-ohif.mjs';

const SAMPLE = `<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="theme-color" content="#000000"><meta name="msapplication-TileImage" content="/assets/mstile-144x144.png"><script>console.time("scriptToView"),window.PUBLIC_URL="/"</script><link rel="manifest" href="/manifest.json"><link rel="icon shortcut" href="/assets/favicon.ico"><link rel="apple-touch-icon" sizes="57x57" href="/assets/apple-touch-icon-57x57.png"><script rel="preload" as="script" src="/app-config.js"></script><script rel="preload" as="script" type="module" src="/init-service-worker.js"></script><title>OHIF Viewer</title><script>function browserImportFunction(n){return import(n)}window.PUBLIC_URL="/"</script><script defer src="/app.bundle.2ebc6810b560fb2f.js"></script><link href="/app.bundle.css" rel="stylesheet"></head><body><noscript> You need to enable JavaScript to run this app. </noscript>
    <div id="react-portal"></div>
    <div id="root"></div></body></html>`;

describe('rewriteOhifIndexHtml', () => {
  const out = rewriteOhifIndexHtml(SAMPLE, { csp: "default-src 'self'" });

  it('serves every asset from /ohif/', () => {
    expect(OHIF_BASE).toBe('/ohif/');
    expect(out).toContain('src="/ohif/app-config.js"');
    expect(out).toContain('src="/ohif/app.bundle.2ebc6810b560fb2f.js"');
    expect(out).toContain('href="/ohif/app.bundle.css"');
    expect(out).toContain('href="/ohif/assets/favicon.ico"');
    expect(out).not.toMatch(/(src|href)="\/(?!ohif\/)/);
  });

  it('removes inline scripts (strict CSP) and loads the boot shim first', () => {
    expect(out).not.toMatch(/<script>[^<]/);
    expect(out).not.toContain('window.PUBLIC_URL="/"');
    const boot = out.indexOf('src="/ohif/tamias-boot.js"');
    const cfg = out.indexOf('src="/ohif/app-config.js"');
    const bundle = out.indexOf('src="/ohif/app.bundle');
    expect(boot).toBeGreaterThan(0);
    expect(boot).toBeLessThan(cfg);
    expect(cfg).toBeLessThan(bundle);
  });

  it('drops the service-worker killer and the competing PWA manifest', () => {
    // OHIF's init-service-worker.js unregisters EVERY service worker on the
    // origin, which would kill the TAMIAS PWA worker.
    expect(out).not.toContain('init-service-worker');
    expect(out).not.toContain('rel="manifest"');
    expect(out).not.toContain('apple-touch-icon');
  });

  it('injects the CSP meta tag before any script', () => {
    const meta = out.indexOf('http-equiv="Content-Security-Policy"');
    expect(meta).toBeGreaterThan(0);
    expect(meta).toBeLessThan(out.indexOf('<script'));
    expect(out).toContain(`content="default-src 'self'"`);
  });

  it('keeps the React mount points', () => {
    expect(out).toContain('<div id="root"></div>');
    expect(out).toContain('<div id="react-portal"></div>');
  });
});

describe('buildOhifCsp', () => {
  const csp = buildOhifCsp();
  it('allows only self, blob:, data:, wasm and the IDC proxy', () => {
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("'wasm-unsafe-eval'");
    expect(csp).toContain('https://proxy.imaging.datacommons.cancer.gov');
    const hosts = csp.match(/https?:\/\/[^\s;]+/g) ?? [];
    expect(new Set(hosts)).toEqual(new Set(['https://proxy.imaging.datacommons.cancer.gov']));
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-eval'/);
    expect(csp).toContain("object-src 'none'");
  });
});

describe('shouldPrune', () => {
  it('drops source maps, OHIF service worker, OIDC and its bundled ORT', () => {
    for (const p of [
      'app.bundle.js.map',
      'dicom-microscopy-viewer/dicomMicroscopyViewer.min.js.map',
      'sw.js',
      'init-service-worker.js',
      'oidc-client.min.js',
      'silent-refresh.html',
      'google.js',
      'ort/ort-wasm.wasm',
      'ort/esm/ort.min.js',
      'manifest.json',
      '_headers',
      '_redirects',
      'serve.json',
      'app-config.js',
    ]) {
      expect(shouldPrune(p), p).toBe(true);
    }
  });
  it('keeps the viewer bundles, codecs, assets and microscopy viewer', () => {
    for (const p of [
      'app.bundle.2ebc6810b560fb2f.js',
      'app.bundle.css',
      '5130ccb17e3f3f5b.wasm',
      'assets/favicon.ico',
      'dicom-microscopy-viewer/dicomMicroscopyViewer.min.js',
      'index.html',
      'polySeg.bundle.bb830462c629693e.js',
    ]) {
      expect(shouldPrune(p), p).toBe(false);
    }
  });
});

describe('rebasing compiled assets', () => {
  it('points the webpack public path at /ohif/ (chunks, workers)', () => {
    const js = 'x;__webpack_require__.p = "/";y;';
    expect(rebaseWebpackPublicPath(js)).toBe('x;__webpack_require__.p = "/ohif/";y;');
    expect(rebaseWebpackPublicPath('no runtime here')).toBe('no runtime here');
  });
  it('rebases root-absolute url() in CSS', () => {
    expect(rebaseCss('a{src:url(/a34f.woff2)} b{background:url(data:x)}')).toBe(
      'a{src:url(/ohif/a34f.woff2)} b{background:url(data:x)}'
    );
  });
});
