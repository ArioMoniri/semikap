import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

/**
 * ohif/app-config.js adds OHIF's measurement tools to the segmentation mode
 * through the OHIF 3.13 `customizationService.mode` phase, so SAM prompts can
 * be drawn without leaving segmentation mode (and losing its labelmaps).
 */

interface ModeBlock {
  'cornerstone.windowLevelPresets'?: { CT?: { $apply?(list: Preset[]): Preset[] } };
  'ohif.hotkeyBindings'?: { $apply?(list: Binding[]): Binding[] };
  toolGroupAdditions?: Record<string, { $push?: unknown[] }>;
  toolbarSections?: { $push?: Array<Record<string, string[]>> };
}

interface Preset {
  id: string;
  description: string;
  window: string;
  level: string;
}
interface Binding {
  commandName: string;
  commandOptions?: Record<string, unknown>;
  label: string;
  keys: string[];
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
    // Length on the bar itself (#157), then the group with the other measurement tools.
    expect(merged.primary?.slice(0, 2)).toEqual(['Length', 'MeasurementTools']);
    for (const id of SEGMENTATION_PRIMARY) expect(merged.primary).toContain(id);
    for (const tool of REQUIRED_TOOLS) expect([...merged.MeasurementTools!, ...merged.primary!]).toContain(tool);
    expect(merged.MeasurementTools).not.toContain('Length');
    // Segmentation toolbox sections are not touched.
    expect(Object.keys(merged).sort()).toEqual(['MeasurementTools', 'primary']);
  });

  it('number keys 1 to 5 set the CT windows in the order the window menu lists them, which names each key (#157)', () => {
    // OHIF 3.13.18's defaults (extensions/cornerstone defaultWindowLevelPresets.ts, core hotkeyBindings.js).
    const ct: Preset[] = [
      { id: 'ct-soft-tissue', description: 'Soft tissue', window: '400', level: '40' },
      { id: 'ct-lung', description: 'Lung', window: '1500', level: '-600' },
      { id: 'ct-liver', description: 'Liver', window: '150', level: '90' },
      { id: 'ct-bone', description: 'Bone', window: '2500', level: '480' },
      { id: 'ct-brain', description: 'Brain', window: '80', level: '40' },
    ];
    const hotkeys: Binding[] = [
      { commandName: 'resetViewport', label: 'Reset', keys: ['space'] },
      ...['ct-soft-tissue', 'ct-lung', 'ct-bone', 'ct-brain'].map((presetName, presetIndex) => ({
        commandName: 'setWindowLevelPreset',
        commandOptions: { presetName, presetIndex },
        label: `W/L Preset ${presetIndex + 1}`,
        keys: [String(presetIndex + 1)],
      })),
    ];
    const menu = block?.['cornerstone.windowLevelPresets']?.CT?.$apply?.(ct) ?? [];
    expect(menu.map((p) => p.description)).toEqual(['Soft tissue (1)', 'Lung (2)', 'Liver (3)', 'Bone (4)', 'Brain (5)']);
    const keys = block?.['ohif.hotkeyBindings']?.$apply?.(hotkeys) ?? [];
    expect(keys.find((b) => b.commandName === 'resetViewport')).toBeDefined();
    const presetKeys = keys.filter((b) => b.commandName === 'setWindowLevelPreset');
    expect(presetKeys).toHaveLength(5);
    // OHIF picks the preset by `presetIndex` in the modality's list (setWindowLevelPreset): key n is the menu's n-th.
    for (const [i, b] of presetKeys.entries()) {
      expect(b.keys).toEqual([String(i + 1)]);
      expect(b.commandOptions).toEqual({ presetIndex: i });
      expect(b.label).toBe(`Window preset ${i + 1} (CT: ${ct[i]!.description.toLowerCase()})`);
    }
  });

  it("starts the segmentation mode with both of the viewer's own panels collapsed (#139)", () => {
    const cfg = loadConfig() as { modesConfiguration?: Record<string, { routes?: unknown }> };
    // modeFactory applies these immutability-helper commands to the mode
    // instance (modes/basic modeFactory, OHIF v3.13.18).
    expect(cfg.modesConfiguration?.['@ohif/mode-segmentation']?.routes).toEqual({
      0: { layoutInstance: { props: { leftPanelClosed: { $set: true }, rightPanelClosed: { $set: true } } } },
    });
  });

  it('opens the segmentation panel when a segmentation is added, and for nothing else', () => {
    const cfg = loadConfig() as { modesConfiguration?: Record<string, { activatePanelTriggers?: unknown }> };
    // The mode's own list is empty; `sourceEvents` are names of segmentationService.EVENTS
    // (modes/basic addActivatePanelTriggers, OHIF v3.13.18).
    expect(cfg.modesConfiguration?.['@ohif/mode-segmentation']?.activatePanelTriggers).toEqual({
      $set: [
        {
          panelId: '@ohif/extension-cornerstone.panelModule.panelSegmentationWithToolsLabelMap',
          sourceServiceName: 'segmentationService',
          sourceEvents: ['SEGMENTATION_ADDED'],
        },
      ],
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

  it('leaves the logo slot empty: the top bar above the viewer already carries the wordmark (#139, L-04)', () => {
    const react = { createElement: (type: string, props: unknown, ...children: unknown[]) => ({ type, props, children }) };
    const slot = config.whiteLabeling?.createLogoComponentFn?.(react);
    // An element all the same: with none, OHIF's header falls back to its own logo.
    expect(slot).toEqual({ type: 'span', props: { 'data-tamias-logo-slot': '', 'aria-hidden': 'true' }, children: [] });
    expect(JSON.stringify(slot)).not.toContain('TAMIAS');
  });

  it('themes OHIF with the TAMIAS accent rgb(47 111 214)', () => {
    const css = readFileSync('ohif/tamias-theme.css', 'utf8');
    expect(css).toMatch(/--primary: 217 67% 51%;/);
    expect(css).toMatch(/--highlight: 217 67% 51%;/);
    // No wordmark in the viewer, so no style for one.
    expect(css).not.toContain('wordmark');
  });
});
