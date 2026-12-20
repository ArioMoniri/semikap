/**
 * Back from MPR to one viewport (#157, F-27): OHIF 3.13 left the Crosshairs
 * tool as the mouse tool and its reference dot on the image. On leaving MPR
 * the mouse tool goes back to the one used before MPR, and Crosshairs is
 * switched off in the viewport that stays (and on again in the next MPR).
 */

interface ToolGroup {
  id: string;
  getActivePrimaryMouseButtonTool?(): string | undefined;
  getToolOptions?(toolName: string): { mode?: string } | undefined;
  hasTool?(toolName: string): boolean;
  setToolDisabled?(toolName: string): void;
  setToolPassive?(toolName: string): void;
  setToolEnabled?(toolName: string): void;
}

interface Win {
  services?: {
    viewportGridService?: {
      EVENTS?: Record<string, string>;
      subscribe?(event: string, cb: () => void): unknown;
      getState?(): { viewports?: Map<string, unknown> } | undefined;
      getActiveViewportId?(): string;
    };
    cornerstoneViewportService?: { getCornerstoneViewport?(id: string): { renderingEngineId?: string; render?(): void } | undefined };
  };
  commandsManager?: { runCommand(name: string, args?: Record<string, unknown>): unknown };
  cornerstoneTools?: {
    ToolGroupManager?: {
      getToolGroup?(id: string): ToolGroup | undefined;
      getToolGroupForViewport?(viewportId: string, renderingEngineId?: string): ToolGroup | undefined;
    };
  };
}

const CROSSHAIRS = 'Crosshairs';
const watched = new WeakSet<object>();

/**
 * Follow the viewer document in `w`. Keyed on its grid service: a reload of the
 * viewer's frame keeps the frame's window but brings new services.
 */
export function resetToolsAfterMpr(w: object): void {
  const win = w as Win;
  const grid = win.services?.viewportGridService;
  const event = grid?.EVENTS?.GRID_STATE_CHANGED;
  if (!grid?.subscribe || !event || watched.has(grid)) return;
  watched.add(grid);
  const groups = win.cornerstoneTools?.ToolGroupManager;
  let inMpr = false;
  /** The mouse tool before MPR. */
  let before: string | undefined;
  /** Tool groups where Crosshairs was switched off here, with the mode it had. */
  const switchedOff = new Map<ToolGroup, string>();
  const groupOf = (id: string) => {
    const vp = win.services?.cornerstoneViewportService?.getCornerstoneViewport?.(id);
    return groups?.getToolGroupForViewport?.(id, vp?.renderingEngineId);
  };
  grid.subscribe(event, () => {
    try {
      const ids = [...(grid.getState?.()?.viewports?.keys() ?? [])];
      const mpr = ids.length > 1 && ids.some((id) => id.startsWith('mpr-'));
      if (mpr && !inMpr) {
        inMpr = true;
        before = groups?.getToolGroup?.('default')?.getActivePrimaryMouseButtonTool?.();
        // Crosshairs back as it was, for this MPR.
        for (const [g, mode] of switchedOff) {
          if (mode === 'Passive') g.setToolPassive?.(CROSSHAIRS);
          else if (mode === 'Enabled') g.setToolEnabled?.(CROSSHAIRS);
        }
        switchedOff.clear();
        return;
      }
      if (!inMpr || ids.length !== 1) return;
      inMpr = false;
      const id = ids[0]!;
      const g = groupOf(id);
      if (!g?.hasTool?.(CROSSHAIRS)) return;
      if (g.getActivePrimaryMouseButtonTool?.() === CROSSHAIRS) {
        win.commandsManager?.runCommand('setToolActiveToolbar', { toolName: before ?? 'WindowLevel' });
      }
      const mode = g.getToolOptions?.(CROSSHAIRS)?.mode;
      if (mode && mode !== 'Disabled') {
        switchedOff.set(g, mode === 'Active' ? 'Passive' : mode);
        g.setToolDisabled?.(CROSSHAIRS);
        win.services?.cornerstoneViewportService?.getCornerstoneViewport?.(id)?.render?.();
      }
    } catch {
      /* the viewer is changing its layout under us: nothing to put back */
    }
  });
}
