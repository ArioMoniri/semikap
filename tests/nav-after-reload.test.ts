import { describe, expect, it } from 'vitest';
import { defaultNav, navAfterLoad, navFromHash, setPanel } from '../src/lib/ui/workspace';

/**
 * After a reload nothing is open yet: the page must not come back on an
 * empty Export step (#152). Radiology and Pathology return to Open; other
 * steps and workspaces stay as they were.
 */
describe('the page after a reload (#152)', () => {
  it('Export of either viewer becomes Open, from the stored state and from the address', () => {
    let nav = setPanel(setPanel(defaultNav(), 'radiology', 'export'), 'pathology', 'export');
    nav = { ...nav, view: 'radiology', lastWorkspace: 'radiology' };
    const after = navAfterLoad(nav);
    expect(after.view).toBe('radiology');
    expect(after.panel.radiology).toBe('open');
    expect(after.panel.pathology).toBe('open');
    expect(navAfterLoad(navFromHash(defaultNav(), '#/radiology/export')).panel.radiology).toBe('open');
  });

  it('leaves other steps and workspaces as they were', () => {
    const nav = setPanel(setPanel(defaultNav(), 'radiology', 'segment'), 'monitor', 'alerts');
    expect(navAfterLoad(nav)).toBe(nav);
  });
});
