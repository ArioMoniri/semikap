import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

/**
 * ohif/app-config.js adds OHIF's measurement tools to the segmentation mode
 * through the OHIF 3.13 `customizationService.mode` phase, so SAM prompts can
 * be drawn without leaving segmentation mode (and losing its labelmaps).
 */

interface ModeBlock {
  toolGroupAdditions?: Record<string, { $push?: unknown[] }>;
  toolbarSections?: { $push?: Array<Record<string, string[]>> };
}

function loadConfig() {
  const win: Record<string, unknown> = {};
  runInNewContext(readFileSync('ohif/app-config.js', 'utf8'), { window: win, console });
  return win.config as { customizationService?: { mode?: Record<string, ModeBlock> } };
}

// The segmentation mode's own composition (modes/segmentation/src/index.tsx,
// cornerstone.segmentationModeToolbarSections primary bar, OHIF v3.13.18).
const SEGMENTATION_PRIMARY = ['WindowLevel', 'Pan', 'Zoom', 'TrackballRotate', 'Capture', 'Layout', 'Crosshairs', 'MoreTools'];
const REQUIRED_TOOLS = ['Probe', 'RectangleROI', 'Length', 'Bidirectional', 'EllipticalROI', 'ArrowAnnotate'];

describe('ohif/app-config.js segmentation-mode customization', () => {
  const block = loadConfig().customizationService?.mode?.segmentation;

  it('targets the segmentation mode through the mode phase', () => {
    expect(block).toBeDefined();
  });

  it('adds the annotation tool pack to every 2D tool group the mode creates', () => {
    for (const group of ['default', 'mpr']) {
      expect(block?.toolGroupAdditions?.[group]?.$push).toEqual([{ $reference: 'cornerstone.annotationTools' }]);
    }
  });

  it('puts a Measurement tools group on the primary toolbar without dropping segmentation tools', () => {
    const pushed = block?.toolbarSections?.$push ?? [];
    // registerModeToolbar shallow-merges section objects in order: emulate it
    // on top of the mode's own sections.
    const merged = Object.assign({ primary: SEGMENTATION_PRIMARY }, ...pushed) as Record<string, string[]>;
    expect(merged.primary?.[0]).toBe('MeasurementTools');
    for (const id of SEGMENTATION_PRIMARY) expect(merged.primary).toContain(id);
    for (const tool of REQUIRED_TOOLS) expect(merged.MeasurementTools).toContain(tool);
    // Segmentation toolbox sections are not touched.
    expect(Object.keys(merged).sort()).toEqual(['MeasurementTools', 'primary']);
  });

  it('starts the segmentation mode with the Studies (thumbnail) panel collapsed', () => {
    const cfg = loadConfig() as { modesConfiguration?: Record<string, unknown> };
    // modeFactory applies these immutability-helper commands to the mode
    // instance (modes/basic modeFactory, OHIF v3.13.18).
    expect(cfg.modesConfiguration?.['@ohif/mode-segmentation']).toEqual({
      routes: { 0: { layoutInstance: { props: { leftPanelClosed: { $set: true } } } } },
    });
  });

  it('keeps dynamic customization loading off', () => {
    const cfg = loadConfig() as Record<string, unknown>;
    expect(cfg.customizationUrlPrefixes).toBeUndefined();
  });
});

describe('ohif/app-config.js TAMIAS chrome', () => {
  const config = loadConfig() as {
    showStudyList?: boolean;
    showPatientInfo?: string;
    whiteLabeling?: { createLogoComponentFn?(react: unknown): unknown };
  };

  it('hides the study list and the patient button the shell already covers', () => {
    expect(config.showStudyList).toBe(false);
    expect(config.showPatientInfo).toBe('disabled');
  });

  it('replaces the OHIF logo with a plain TAMIAS wordmark', () => {
    const react = { createElement: (type: string, props: unknown, ...children: unknown[]) => ({ type, props, children }) };
    expect(config.whiteLabeling?.createLogoComponentFn?.(react)).toEqual({
      type: 'span',
      props: { className: 'tamias-wordmark' },
      children: ['TAMIAS'],
    });
  });

  it('themes OHIF with the TAMIAS accent rgb(47 111 214)', () => {
    const css = readFileSync('ohif/tamias-theme.css', 'utf8');
    expect(css).toMatch(/--primary: 217 67% 51%;/);
    expect(css).toMatch(/--highlight: 217 67% 51%;/);
    expect(css).toContain('.tamias-wordmark');
  });
});
