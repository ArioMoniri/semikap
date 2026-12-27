import { describe, expect, it } from 'vitest';
import {
  COMMAND_GROUPS,
  HOME_LINKS,
  HOME_TASKS,
  PANEL_TITLES,
  commandPath,
  panelNav,
  railItemLabel,
  SETTINGS,
  STATIC_COMMANDS,
  VIEW_TITLES,
  commandsWith,
  goTo,
  bestHit,
  isMacPlatform,
  paletteKeyAction,
  matchRange,
  nextFilter,
  paletteShortcutLabel,
  shortcutLabel,
  recentCommands,
  requestReopen,
  takeReopen,
  chooseAgainText,
  recentEntries,
  scoreCommand,
  searchCommands,
  settingAnchorId,
  type Command,
} from '../src/lib/ui/commands';
import { GLOSSARY } from '../src/lib/ui/glossary';
import {
  PANELS,
  WORKSPACES,
  defaultNav,
  selectPanel,
  type WorkspaceId,
} from '../src/lib/ui/workspace';
import type { RecentFile } from '../src/lib/state/recent-files';

const flat = (
  q: string,
  cmds: readonly Command[] = STATIC_COMMANDS,
  filter: Parameters<typeof searchCommands>[2] = 'all'
) => searchCommands(cmds, q, filter).flatMap((g) => g.items.map((i) => i.command));

const goesTo = (c: Command | undefined) => (c?.action.kind === 'go' ? c.action.to : null);

const file = (over: Partial<RecentFile> = {}): RecentFile => ({
  id: '1-liver.nii.gz',
  kind: 'image',
  name: 'liver.nii.gz',
  path: 'liver.nii.gz',
  bytes: 1024,
  loadedAt: '2026-12-01T10:00:00.000Z',
  ...over,
});

describe('command registry', () => {
  it('has unique ids and a known group for every command', () => {
    const ids = STATIC_COMMANDS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of STATIC_COMMANDS) {
      expect(COMMAND_GROUPS).toContain(c.group);
      expect(c.title.trim()).not.toBe('');
      // Helper text is one line (UX spec 9.1.7).
      if (c.description) expect(c.description.length, c.id).toBeLessThanOrEqual(120);
    }
  });

  it('offers every workspace and every panel under Go to, with a human title', () => {
    const goto = STATIC_COMMANDS.filter((c) => c.group === 'goto');
    for (const ws of WORKSPACES) {
      const c = goto.find((x) => {
        const to = goesTo(x);
        return to?.view === ws && !('panel' in to && to.panel);
      });
      expect(c?.title, ws).toBe(VIEW_TITLES[ws]);
      for (const p of PANELS[ws] as readonly string[]) {
        // One saved comparison is a place with an id: the palette lists each by name instead.
        if (ws === 'evaluate' && p === 'result') continue;
        const pc = goto.find((x) => {
          const to = goesTo(x);
          return to?.view === ws && 'panel' in to && to.panel === p;
        });
        expect(pc?.title, `${ws}/${p}`).toBe((PANEL_TITLES[ws] as Record<string, string>)[p]);
        // Review's viewers are named as a path: "Review › Pathology".
        expect(pc?.where).toBe(ws === 'radiology' || ws === 'pathology' ? `Review › ${VIEW_TITLES[ws]}` : VIEW_TITLES[ws]);
      }
    }
    expect(goto.some((c) => goesTo(c)?.view === 'settings')).toBe(true);
  });

  it('shows the Alt+Shift shortcut of each workspace', () => {
    const ws = (id: WorkspaceId) => STATIC_COMMANDS.find((c) => c.id === `goto:${id}`);
    expect(ws('radiology')?.shortcut).toBe('Alt+Shift+1');
    expect(ws('pathology')?.shortcut).toBe('Alt+Shift+2');
    expect(ws('evaluate')?.shortcut).toBe('Alt+Shift+3');
    expect(ws('library')?.shortcut).toBe('Alt+Shift+4');
    expect(ws('monitor')?.shortcut).toBe('Alt+Shift+5');
    expect(STATIC_COMMANDS.find((c) => c.id === 'goto:settings')?.shortcut).toBe('Alt+Shift+0');
  });

  it('has a Help entry for every glossary term, showing its definition', () => {
    for (const t of GLOSSARY) {
      const c = STATIC_COMMANDS.find((x) => x.action.kind === 'term' && x.action.term === t.id);
      expect(c?.group, t.id).toBe('help');
      expect(c?.description).toBe(t.definition);
      expect(c?.keywords).toContain(t.technical);
    }
  });

  it('has a Settings entry for every settings row, with a stable anchor id', () => {
    for (const s of SETTINGS) {
      // Label lists moved to Library (#94): the palette opens them there.
      if (s.id === 'label-schema') {
        expect(STATIC_COMMANDS.some((x) => x.id === 'goto:library/labels')).toBe(true);
        continue;
      }
      const c = STATIC_COMMANDS.find(
        (x) => x.action.kind === 'setting' && x.action.setting === s.id
      );
      expect(c?.group, s.id).toBe('settings');
      expect(settingAnchorId(s.id)).toMatch(/^setting-[a-z0-9-]+$/);
    }
    expect(new Set(SETTINGS.map((s) => s.id)).size).toBe(SETTINGS.length);
    expect(SETTINGS.map((s) => s.label)).toEqual(
      expect.arrayContaining(['Theme', 'Hugging Face token', 'Model download folder'])
    );
  });

  it('marks four Home tasks, in the order Home shows them', () => {
    expect(HOME_TASKS).toHaveLength(4);
    for (const c of HOME_TASKS) expect(c.group).toBe('tasks');
    const opens = (c: Command) => (c.action.kind === 'reopen' ? c.action.to : goesTo(c));
    expect(HOME_TASKS.map((c) => [c.title, opens(c)])).toEqual([
      ['Compare two models', { view: 'evaluate', panel: 'new' }],
      ['Check a model over time', { view: 'monitor', panel: 'overview' }],
      ['Review a study', { view: 'radiology', panel: 'open' }],
      ['Annotate', { view: 'radiology', panel: 'segment' }],
    ]);
    // Each card has its one sentence.
    for (const c of HOME_TASKS) expect(c.description, c.id).toBeTruthy();
  });

  it('marks the six smaller Home links, from the same registry', () => {
    expect(HOME_LINKS.map((c) => c.title)).toEqual([
      'Import results from a spreadsheet',
      'Compare readers with an AI',
      "Score an agent's work-up",
      'Try a foundation model',
      'Search the public archive (IDC)',
      // Opens the one Add model sheet (PR 13).
      'Add a model…',
    ]);
    for (const c of [...HOME_TASKS, ...HOME_LINKS]) {
      expect(STATIC_COMMANDS).toContain(c);
      // "Search the public archive (IDC)" reopens Open on the IDC source (#76).
      expect(['go', 'reopen', 'add-model'], c.id).toContain(c.action.kind);
    }
    expect(new Set([...HOME_TASKS, ...HOME_LINKS]).size).toBe(10);
  });

  it('says where a command leads, as the page is named in the app', () => {
    expect(HOME_TASKS.map(commandPath)).toEqual([
      'Evaluate › New comparison',
      'Monitor › Overview',
      'Review › Radiology › Open',
      'Review › Radiology › Segment',
    ]);
    expect(commandPath(STATIC_COMMANDS.find((c) => c.id === 'goto:home')!)).toBe('Home');
    expect(commandPath(STATIC_COMMANDS.find((c) => c.id === 'task:stop-rule')!)).toBe('Monitor › Alerts');
    // Every Monitor tab is offered under Go to as "Monitor › <tab>".
    const monitor = STATIC_COMMANDS.filter((c) => c.group === 'goto' && c.id.startsWith('goto:monitor/')).map(commandPath);
    expect(monitor).toEqual(['Monitor › Overview', 'Monitor › Agreement', 'Monitor › Inputs', 'Monitor › Alerts', 'Monitor › Subgroups']);
    expect(commandPath(STATIC_COMMANDS.find((c) => c.id === 'setting:theme')!)).toBe(
      'Settings › Appearance'
    );
  });

  it('goes Home from the palette, without a shortcut digit', () => {
    const home = STATIC_COMMANDS.find((c) => c.id === 'goto:home');
    expect(home?.title).toBe('Home');
    expect(home?.group).toBe('goto');
    expect(home?.shortcut).toBeUndefined();
    expect(goesTo(home)).toEqual({ view: 'home' });
    expect(VIEW_TITLES.home).toBe('Home');
    expect(flat('home')[0]?.id).toBe('goto:home');
    expect(flat('go to home')[0]?.id).toBe('goto:home');
  });

  it('"Show getting started" brings the checklist back', () => {
    const c = flat('show getting started')[0];
    expect(c?.title).toBe('Show getting started');
    expect(c?.action).toEqual({ kind: 'getting-started' });
    expect(c?.where).toBe('Home');
    expect(flat('checklist')[0]?.id).toBe(c?.id);
  });

  it('every navigation target names a real panel', () => {
    for (const c of STATIC_COMMANDS) {
      const to = goesTo(c);
      if (!to || to.view === 'settings' || !('panel' in to) || !to.panel) continue;
      expect(PANELS[to.view] as readonly string[], c.id).toContain(to.panel);
    }
  });
});

describe('rail labels', () => {
  it('says the warning dot on Monitor in words', () => {
    expect(railItemLabel('monitor', 0)).toBe('Monitor');
    expect(railItemLabel('monitor', 1)).toBe('Monitor, 1 alert waiting');
    expect(railItemLabel('monitor', 2)).toBe('Monitor, 2 alerts waiting');
    expect(railItemLabel('evaluate', 3)).toBe('Evaluate');
    expect(railItemLabel('library', 3)).toBe('Library');
  });
});

describe('Home task copy', () => {
  it('says what monitoring is for in plain words', () => {
    const c = STATIC_COMMANDS.find((x) => x.id === 'task:check-over-time')!;
    expect(c.description).toBe('Track how a deployed model’s results and inputs change month by month');
  });

  it('does not promise a winner when two models are compared (#263)', () => {
    const c = STATIC_COMMANDS.find((x) => x.id === 'task:compare-models')!;
    expect(c.description).toBe('Score both on the same cases and see whether they differ');
    expect(STATIC_COMMANDS.some((x) => /which is better/i.test(x.description ?? ''))).toBe(false);
  });
});

describe('recent files', () => {
  const now = new Date('2026-12-01T12:00:00.000Z').getTime();

  it('lists the names Settings › Files shows, newest first, with when they were opened', () => {
    const cmds = recentCommands([file(), file({ id: '2', name: 'unet.onnx', kind: 'model' })], { now });
    expect(cmds.map((c) => c.title)).toEqual(['liver.nii.gz', 'unet.onnx']);
    expect(cmds[0]?.group).toBe('recent');
    expect(cmds[0]?.description).toBe('Image · 2 h ago');
    expect(cmds[1]?.description).toMatch(/^Model · /);
  });

  it('leads each kind to the page that opens it, with that page’s file picker', () => {
    const to = (f: RecentFile) => {
      const a = recentCommands([f], { now })[0]!.action;
      return a.kind === 'reopen' ? [a.to, a.picker] : a;
    };
    expect(to(file())).toEqual([{ view: 'radiology', panel: 'open' }, 'radiology-data']);
    expect(to(file({ workspace: 'pathology' }))).toEqual([{ view: 'pathology', panel: 'open' }, 'pathology-slide']);
    // Entries saved before `workspace` existed: slides and slide models by id.
    expect(to(file({ id: '1700000000000-slide-CMU-1.svs' }))).toEqual([
      { view: 'pathology', panel: 'open' },
      'pathology-slide',
    ]);
    expect(to(file({ id: '1700000000000-pathmodel-tiles.onnx', kind: 'model' }))).toEqual([
      { view: 'pathology', panel: 'run' },
      'pathology-model',
    ]);
    expect(to(file({ kind: 'model' }))).toEqual([{ view: 'radiology', panel: 'run' }, 'radiology-model']);
    expect(to(file({ kind: 'mask' }))).toEqual([{ view: 'radiology', panel: 'segment' }, 'radiology-segment']);
    expect(to(file({ kind: 'sam-model' }))).toEqual([{ view: 'radiology', panel: 'segment' }, 'radiology-segment']);
    expect(commandPath(recentCommands([file({ kind: 'model' })], { now })[0]!)).toBe('Review › Radiology › Run');
    expect(commandPath(recentCommands([file({ workspace: 'pathology' })], { now })[0]!)).toBe(
      'Review › Pathology › Open'
    );
  });

  it('reloads a model still in browser storage; anything else is chosen again', () => {
    const model = file({ kind: 'model', hash: 'abc' });
    const [cached] = recentEntries([model], { now, cachedModels: ['abc'] });
    expect(cached!.command.action).toMatchObject({ kind: 'reopen', modelHash: 'abc' });
    expect(cached!.label).toBe('Load again');
    const [gone] = recentEntries([model], { now, cachedModels: [] });
    expect(gone!.command.action).not.toHaveProperty('modelHash');
    expect(gone!.label).toBe('Open again…');
    expect(recentEntries([file()], { now })[0]!.label).toBe('Open again…');
  });

  it('a file of one\'s own says it has to be chosen again; an example does not (#152)', () => {
    const own = recentEntries([file({ name: 'CT_chest.nii.gz' })], { now })[0]!;
    expect(own.command.action).toMatchObject({ kind: 'reopen', chooseAgain: { name: 'CT_chest.nii.gz', from: 'file' } });
    expect(chooseAgainText({ name: 'CT_chest.nii.gz', from: 'file' }, { desktop: false })).toBe(
      'The browser no longer has access to CT_chest.nii.gz. Choose it again to open it.'
    );
    // The desktop app is not a browser.
    expect(chooseAgainText({ name: 'CT_chest.nii.gz', from: 'file' }, { desktop: true })).toBe(
      'Choose CT_chest.nii.gz again to open it.'
    );
    const example = recentEntries([file({ name: 'CT_AVM.nii.gz', path: 'example:avm' })], { now })[0]!;
    expect(example.command.action).not.toHaveProperty('chooseAgain');
    // A model in storage loads at once; should it have gone, it says the same as any file of one's own.
    const [cached] = recentEntries([file({ kind: 'model', name: 'unet.onnx', hash: 'abc' })], { now, cachedModels: ['abc'] });
    expect(cached!.command.action).toMatchObject({ modelHash: 'abc', chooseAgain: { name: 'unet.onnx', from: 'file' } });
  });

  it('a slide of one\'s own is named by its format and size, never its file name (#262)', () => {
    const slide = file({ id: '1-slide-jpeg', name: 'JPEG slide (2,560 × 1,024 px)', path: 'JPEG slide (2,560 × 1,024 px)', workspace: 'pathology' });
    const [entry] = recentEntries([slide], { now });
    expect(entry!.command.action).toMatchObject({ chooseAgain: { name: 'JPEG slide (2,560 × 1,024 px)', from: 'slide' } });
    expect(chooseAgainText({ name: 'JPEG slide (2,560 × 1,024 px)', from: 'slide' }, { desktop: false })).toBe(
      'The browser no longer has access to this JPEG slide (2,560 × 1,024 px). Choose it again to open it.'
    );
    expect(chooseAgainText({ name: 'JPEG slide (2,560 × 1,024 px)', from: 'slide' }, { desktop: true })).toBe(
      'Choose this JPEG slide (2,560 × 1,024 px) again to open it.'
    );
    // Radiology keeps its own names.
    const ct = recentEntries([file({ name: 'CT_chest.nii.gz', workspace: 'radiology' })], { now })[0]!;
    expect(ct.command.action).toMatchObject({ chooseAgain: { name: 'CT_chest.nii.gz', from: 'file' } });
  });

  it('a catalogue model no longer stored is downloaded again, not chosen from disk (#152)', () => {
    const entry = file({ kind: 'model', name: 'TotalSegmentator lite (catalogue)', path: 'huggingface.co · org/model', hash: 'h1' });
    const [gone] = recentEntries([entry], { now, cachedModels: [] });
    expect(gone!.command.action).toMatchObject({ chooseAgain: { name: 'TotalSegmentator lite', from: 'catalogue' } });
    for (const desktop of [false, true]) {
      const text = chooseAgainText({ name: 'TotalSegmentator lite', from: 'catalogue' }, { desktop });
      expect(text).toBe('TotalSegmentator lite is no longer on this device. Download it again from Library › Add a model.');
      expect(text).not.toMatch(/browser|access/);
    }
  });

  it('gives the time relative and in full', () => {
    const [e] = recentEntries([file()], { now });
    expect(e!.relative).toBe('2 h ago');
    expect(e!.iso).toBe('2026-12-01T10:00:00.000Z');
    expect(e!.full).toMatch(/2026/);
  });

  it('caps the list', () => {
    const many = Array.from({ length: 30 }, (_, i) => file({ id: String(i), name: `f${i}.nii` }));
    expect(recentCommands(many).length).toBeLessThanOrEqual(8);
  });
});

describe('search ranking', () => {
  it('"drift" lands on Monitor › Inputs first (the 9.2 rename to Input change)', () => {
    const first = flat('drift')[0];
    expect(goesTo(first)).toEqual({ view: 'monitor', panel: 'inputs' });
    expect(commandPath(first!)).toBe('Monitor › Inputs');
    // The glossary entry is found too.
    expect(flat('drift').some((c) => c.id === 'help:input-change')).toBe(true);
  });

  it('"monitor alerts" finds Monitor › Alerts by workspace and tab name', () => {
    const hits = flat('monitor alerts');
    expect(hits.slice(0, 3).map(commandPath)).toContain('Monitor › Alerts');
    expect(flat('evaluate leaderboard').slice(0, 3).map(commandPath)).toContain('Evaluate › Leaderboard');
    // The old workspace names still find the renamed workspaces (UX spec §9.2).
    expect(flat('benchmark leaderboard').slice(0, 3).map(commandPath)).toContain('Evaluate › Leaderboard');
    expect(flat('benchmark').map((c) => c.id)).toContain('goto:evaluate');
    expect(flat('library').map((c) => c.id)).toContain('goto:library');
    expect(flat('models').map((c) => c.id)).toContain('goto:library');
  });

  it('"lock" finds Freeze comparison', () => {
    const titles = flat('lock').map((c) => c.title);
    expect(titles.some((t) => /Freeze/.test(t))).toBe(true);
  });

  it('"roc" finds Classification and detection through the alias table', () => {
    const hits = flat('roc');
    expect(hits.some((c) => c.title === 'Classification and detection')).toBe(true);
  });

  it('finds Library › Label lists and the Readers section', () => {
    expect(flat('label schema')[0]?.id).toBe('goto:library/labels');
    expect(flat('label list')[0]?.id).toBe('goto:library/labels');
    expect(flat('label').some((c) => c.id === 'setting:label-schema')).toBe(false);
    const readers = flat('consensus').find((c) => c.id === 'task:readers');
    // Readers vs AI is a comparison type; its setup holds the reader masks too (#98).
    expect(goesTo(readers)).toEqual({ view: 'evaluate', panel: 'new', sub: 'cases?kind=readers' });
  });

  it('"theme" puts the Theme setting first', () => {
    expect(flat('theme')[0]?.id).toBe('setting:theme');
  });

  it('"hd95" and "what is hd95" find the boundary error term', () => {
    expect(flat('hd95')[0]?.id).toBe('help:hd95');
    expect(flat('what is HD95?')[0]?.id).toBe('help:hd95');
  });

  it('matches typos as a subsequence, but ranks contiguous matches higher', () => {
    expect(top('hugface')?.id).toBe('setting:huggingface-token');
    const exact = scoreCommand(STATIC_COMMANDS.find((c) => c.id === 'setting:theme')!, 'theme');
    const fuzzy = scoreCommand(STATIC_COMMANDS.find((c) => c.id === 'setting:theme')!, 'thme');
    expect(exact).toBeGreaterThan(fuzzy);
    expect(fuzzy).toBeGreaterThan(0);
  });

  it('matches several words in any order', () => {
    expect(flat('models compare').some((c) => c.id === 'task:compare-models')).toBe(true);
  });

  it('returns nothing for nonsense', () => {
    expect(flat('zzzqqq')).toEqual([]);
  });

  it('keeps the group order of spec 6 and puts the best match first in each group', () => {
    const groups = searchCommands(STATIC_COMMANDS, 'compa', 'all').map((g) => g.group);
    const order = groups.map((g) => COMMAND_GROUPS.indexOf(g));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(groups[0]).toBe('tasks');
  });

  it('drops weak matches when strong ones exist', () => {
    const hits = searchCommands(STATIC_COMMANDS, 'theme', 'all').flatMap((g) => g.items);
    const top = hits[0]!.score;
    for (const h of hits) expect(h.score).toBeGreaterThanOrEqual(top * 0.5);
  });

  it('an empty query shows Recent and then the four Home tasks', () => {
    const cmds = commandsWith([file()]);
    const groups = searchCommands(cmds, '  ', 'all');
    expect(groups.map((g) => g.group)).toEqual(['tasks', 'recent']);
    expect(groups[0]?.items.map((i) => i.command)).toEqual(HOME_TASKS);
    expect(groups[1]?.items[0]?.command.title).toBe('liver.nii.gz');
  });

  it('a filter keeps one group, without the per-group cap', () => {
    const groups = searchCommands(STATIC_COMMANDS, '', 'help');
    expect(groups.map((g) => g.group)).toEqual(['help']);
    expect(groups[0]?.items.length).toBe(GLOSSARY.length);
    expect(flat('e', STATIC_COMMANDS, 'settings').every((c) => c.group === 'settings')).toBe(true);
  });

  it('Tab cycles the filter through every group and back to all', () => {
    let f: ReturnType<typeof nextFilter> = 'all';
    const seen: string[] = [];
    for (let i = 0; i <= COMMAND_GROUPS.length; i++) {
      seen.push(f);
      f = nextFilter(f, 1);
    }
    expect(seen).toEqual(['all', ...COMMAND_GROUPS]);
    expect(f).toBe('all');
    expect(nextFilter('all', -1)).toBe(COMMAND_GROUPS[COMMAND_GROUPS.length - 1]);
  });

  it('finds the range to highlight in a title', () => {
    expect(matchRange('Compare two models', 'compa')).toEqual([0, 5]);
    expect(matchRange('Compare two models', 'TWO')).toEqual([8, 11]);
    expect(matchRange('Compare two models', 'xyz')).toBeNull();
    expect(matchRange('Compare two models', '')).toBeNull();
  });
});

/** The command Enter runs: the best match, wherever its group is shown. */
const top = (q: string) => {
  const groups = searchCommands(STATIC_COMMANDS, q, 'all');
  return groups.flatMap((g) => g.items)[bestHit(groups)]?.command;
};

describe('Library › Datasets', () => {
  it('"Add a dataset" opens Datasets with the folder picker; "open datasets" finds the page', () => {
    expect(STATIC_COMMANDS.find((c) => c.id === 'task:add-dataset')?.action).toEqual({
      kind: 'reopen',
      to: { view: 'library', panel: 'datasets' },
      picker: 'library-dataset',
    });
    expect(top('add a dataset')?.id).toBe('task:add-dataset');
    expect(top('open datasets')?.id).toBe('goto:library/datasets');
    expect(top('dataset manifest')?.id).toBe('goto:library/datasets');
  });
});

describe('Annotate (#94)', () => {
  it('opens Review › Segment with the label list chooser focused', () => {
    expect(STATIC_COMMANDS.find((c) => c.id === 'task:annotate')?.action).toEqual({
      kind: 'reopen',
      to: { view: 'radiology', panel: 'segment' },
      picker: 'radiology-annotate',
    });
  });
});

describe('Review (UX spec §3.2)', () => {
  it('lists both viewers with the same four steps, under Review', () => {
    for (const ws of ['radiology', 'pathology'] as const) {
      expect(panelNav(ws).map((p) => p.label)).toEqual(['Open', 'Run', 'Segment', 'Export']);
      expect(STATIC_COMMANDS.find((c) => c.id === `goto:${ws}`)?.where).toBe('Review');
    }
  });

  it('finds the steps by the old tab names Data and Model', () => {
    const hits = (q: string) =>
      searchCommands(STATIC_COMMANDS, q, 'goto').flatMap((g) => g.items.map((i) => i.command.id));
    expect(hits('radiology data')).toContain('goto:radiology/open');
    expect(hits('radiology model')).toContain('goto:radiology/run');
    expect(hits('review run')).toEqual(expect.arrayContaining(['goto:radiology/run', 'goto:pathology/run']));
  });

  it('"Search the public archive (IDC)" opens Open on the IDC source (#76)', () => {
    expect(STATIC_COMMANDS.find((c) => c.id === 'task:search-idc')?.action).toEqual({
      kind: 'reopen',
      to: { view: 'radiology', panel: 'open' },
      picker: 'radiology-idc',
    });
  });

  it('opens a slide on Pathology › Open', () => {
    expect(goesTo(STATIC_COMMANDS.find((c) => c.id === 'task:open-slide')!)).toEqual({ view: 'pathology', panel: 'open' });
  });
});

describe('Enter runs the best match (review M2, M3)', () => {
  it('"files" runs Settings › Files, though Tasks are listed first', () => {
    expect(top('files')?.id).toBe('setting:files');
  });

  it('bestHit is the first of the highest scores in display order, or -1', () => {
    expect(bestHit([])).toBe(-1);
    const groups = searchCommands(STATIC_COMMANDS, 'drift', 'all');
    expect(bestHit(groups)).toBe(0);
  });

  const EXPECTED: Array<[string, string | { view: string; panel?: string }]> = [
    ['dice', { view: 'evaluate', panel: 'score' }],
    ['hd95', 'help:hd95'],
    ['hausdorff', 'help:hd95'],
    ['auroc', 'task:compare-auroc'],
    ['export seg', { view: 'radiology', panel: 'export' }],
    ['public archive', 'task:search-idc'],
    ['idc', 'task:search-idc'],
    ['import', 'task:import-results'],
    ['profile', 'task:profiles'],
    ['delete profile', 'task:profiles'],
    ['labels', 'goto:library/labels'],
    ['readers', 'task:readers'],
    ['stapl', 'task:readers'],
    ['kappa', 'task:readers'],
    ['icc', 'task:readers'],
    ['fleiss', 'task:readers'],
    ['krippendorff', 'task:readers'],
    ['freeze', 'task:freeze'],
    ['bundle', 'task:bundle'],
    ['audit', 'setting:audit-log'],
    ['token', 'setting:huggingface-token'],
    ['theme', 'setting:theme'],
    ['sam', 'task:segment-sam'],
    ['bootstrap', { view: 'evaluate', panel: 'leaderboard' }],
    ['confidence interval', { view: 'evaluate', panel: 'leaderboard' }],
    ['wilcoxon', { view: 'evaluate', panel: 'leaderboard' }],
    ['bland altman', { view: 'evaluate', panel: 'analysis' }],
    ['webgpu', 'setting:gpu'],
    ['gpu', 'setting:gpu'],
    ['show keyboard shortcuts', 'task:show-shortcuts'],
    ['hotkeys', 'task:show-shortcuts'],
    ['ece', 'help:brier'],
    ['calibration', 'help:brier'],
    ['p value', 'help:alpha'],
    // Issue 78: the words on-screen text and Get started use.
    ['sample records', 'task:check-over-time'],
    ['sample', 'task:check-over-time'],
    ['set up monitoring', 'task:check-over-time'],
    ['try with example data', 'task:compare-models'],
    ['threshold demo', 'task:open-example'],
    ['verdict', 'task:compare-models'],
  ];
  for (const [q, want] of EXPECTED) {
    it(`"${q}"`, () => {
      const c = top(q);
      if (typeof want === 'string') expect(c?.id).toBe(want);
      else expect(goesTo(c)).toEqual(want);
    });
  }

  it('"try with example data" also finds the Foundation toy demo; "verdict" finds the Leaderboard', () => {
    expect(flat('try with example data').map((c) => c.id)).toContain('task:try-foundation');
    expect(flat('verdict').map((c) => c.id)).toContain('goto:evaluate/leaderboard');
    expect(flat('sample records').map((c) => c.id)).toContain('goto:monitor/overview');
  });

  it('"glossary" and "help" list the Help group', () => {
    for (const q of ['glossary', 'help']) {
      const groups = searchCommands(STATIC_COMMANDS, q, 'all');
      expect(groups.map((g) => g.group)).toContain('help');
      expect(top(q)?.group).toBe('help');
    }
  });

  it('short or loose queries do not return junk', () => {
    expect(flat('undo')).toEqual([]);
    expect(flat('sam').some((c) => c.id === 'task:open-example')).toBe(false);
    // Three letters only match whole words or word starts, never mid-word.
    expect(flat('ece').every((c) => c.id === 'help:brier')).toBe(true);
    // The glossary's ICC term (#98) and the readers task.
    expect(flat('icc').every((c) => c.id === 'task:readers' || c.id === 'help:icc')).toBe(true);
    // A loose subsequence (under 60% tight) is not a match.
    expect(flat('fndtn')).toEqual([]);
  });

  it('the profile task opens the profile picker', () => {
    expect(STATIC_COMMANDS.find((c) => c.id === 'task:profiles')?.action).toEqual({
      kind: 'profiles',
    });
  });
});

describe('navigation', () => {
  it('goes to a panel, showing and expanding its workspace', () => {
    const start = { ...defaultNav(), collapsed: { ...defaultNav().collapsed, evaluate: true } };
    const nav = goTo(start, { view: 'evaluate', panel: 'traces' });
    expect(nav.view).toBe('evaluate');
    expect(nav.panel.evaluate).toBe('traces');
    expect(nav.collapsed.evaluate).toBe(false);
    const mon = goTo(nav, { view: 'monitor', panel: 'alerts' });
    expect(mon.view).toBe('monitor');
    expect(mon.panel.monitor).toBe('alerts');
  });

  it('never toggles: going to the view already shown keeps it open', () => {
    const inSettings = goTo(defaultNav(), { view: 'settings' });
    expect(inSettings.view).toBe('settings');
    expect(goTo(inSettings, { view: 'settings' }).view).toBe('settings');
    const rad = goTo(defaultNav(), { view: 'radiology' });
    expect(rad.view).toBe('radiology');
    expect(rad.collapsed.radiology).toBe(false);
  });

  it('goes Home, keeping each workspace as it was', () => {
    const start = selectPanel(defaultNav(), 'evaluate', 'traces');
    const nav = goTo(start, { view: 'home' });
    expect(nav.view).toBe('home');
    expect(nav.panel).toEqual(start.panel);
    expect(goTo(nav, { view: 'home' })).toEqual(nav);
  });

  it('a workspace without a panel keeps the panel it had', () => {
    const nav = goTo(selectPanel(defaultNav(), 'evaluate', 'traces'), { view: 'radiology' });
    expect(goTo(nav, { view: 'evaluate' }).panel.evaluate).toBe('traces');
  });
});

describe('palette shortcut', () => {
  const key = (over: Partial<Parameters<typeof paletteKeyAction>[0]>) => ({
    key: 'k',
    code: 'KeyK',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    ...over,
  });

  it('is Ctrl+K off a Mac and ⌘K on a Mac, never the other', () => {
    expect(paletteKeyAction(key({ ctrlKey: true }), false)).toBe('toggle');
    expect(paletteKeyAction(key({ metaKey: true }), false)).toBeNull();
    expect(paletteKeyAction(key({ metaKey: true }), true)).toBe('toggle');
    expect(paletteKeyAction(key({ ctrlKey: true }), true)).toBeNull();
    expect(paletteKeyAction(key({ ctrlKey: true, metaKey: true }), false)).toBeNull();
  });

  it('a held key repeats nothing, but the browser does not get it either', () => {
    expect(paletteKeyAction(key({ ctrlKey: true, repeat: true }), false)).toBe('ignore');
  });

  it('matches the letter K on any layout', () => {
    // Upper case (Caps Lock) is still K.
    expect(paletteKeyAction(key({ ctrlKey: true, key: 'K' }), false)).toBe('toggle');
    // Dvorak / Colemak: the letter K sits on another physical key.
    expect(paletteKeyAction(key({ ctrlKey: true, key: 'k', code: 'KeyV' }), false)).toBe('toggle');
    expect(paletteKeyAction(key({ ctrlKey: true, key: 't', code: 'KeyK' }), false)).toBeNull();
    // Non-Latin layouts fall back to the physical key.
    expect(paletteKeyAction(key({ ctrlKey: true, key: 'л', code: 'KeyK' }), false)).toBe('toggle');
    expect(paletteKeyAction(key({ ctrlKey: true, key: 'л', code: 'KeyJ' }), false)).toBeNull();
  });

  it('ignores plain K and other modifier combinations', () => {
    expect(paletteKeyAction(key({}), false)).toBeNull();
    expect(paletteKeyAction(key({ ctrlKey: true, shiftKey: true }), false)).toBeNull();
    expect(paletteKeyAction(key({ ctrlKey: true, altKey: true }), false)).toBeNull();
    expect(paletteKeyAction(key({ ctrlKey: true, key: 'j', code: 'KeyJ' }), false)).toBeNull();
  });

  it('detects a Mac from the platform, or the user agent when there is none', () => {
    expect(isMacPlatform({ platform: 'MacIntel', userAgent: '' })).toBe(true);
    expect(isMacPlatform({ platform: 'iPad', userAgent: '' })).toBe(true);
    expect(isMacPlatform({ platform: 'Linux x86_64', userAgent: 'Mozilla/5.0 (Macintosh)' })).toBe(
      false
    );
    expect(isMacPlatform({ platform: 'Win32', userAgent: '' })).toBe(false);
    expect(
      isMacPlatform({ platform: '', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)' })
    ).toBe(true);
    expect(
      isMacPlatform({ userAgentData: { platform: 'macOS' }, platform: '', userAgent: '' })
    ).toBe(true);
  });

  it('is labelled for the platform', () => {
    expect(paletteShortcutLabel(true)).toBe('⌘K');
    expect(paletteShortcutLabel(false)).toBe('Ctrl K');
    expect(shortcutLabel('Alt+Shift+3', true)).toBe('Option+Shift+3');
    expect(shortcutLabel('Alt+Shift+3', false)).toBe('Alt+Shift+3');
  });
});

describe('a reopen request outlives a page that is not mounted yet', () => {
  it('is kept for the page that takes it, once', () => {
    const g = globalThis as { window?: unknown };
    const had = 'window' in g;
    const events: unknown[] = [];
    g.window = { dispatchEvent: (e: unknown) => events.push(e) };
    try {
      requestReopen('radiology-idc');
      expect(events).toHaveLength(1);
      // Another page does not take it.
      expect(takeReopen(['pathology-slide'])).toBeNull();
      expect(takeReopen(['radiology-data', 'radiology-idc'])).toBe('radiology-idc');
      expect(takeReopen(['radiology-data', 'radiology-idc'])).toBeNull();
    } finally {
      if (!had) delete g.window;
    }
  });
});

describe('the example comparisons (#270)', () => {
  const byId = (id: string) => STATIC_COMMANDS.find((c) => c.id === id);
  it('"Compare the two example models" builds the 24-case example, which gives a verdict', () => {
    const c = byId('task:compare-examples')!;
    expect(c.title).toBe('Compare the two example models');
    expect(c.action).toEqual({ kind: 'go', to: { view: 'evaluate', panel: 'new', sub: 'review?example=segmentation' } });
    expect(c.description).toMatch(/24 cases/);
  });
  it('one command per example: the made-up table is not offered twice', () => {
    const subs = STATIC_COMMANDS.filter((c) => c.action.kind === 'go' && c.action.to.sub?.startsWith('review?example=')).map(
      (c) => (c.action.kind === 'go' ? c.action.to.sub : '')
    );
    expect(new Set(subs).size).toBe(subs.length);
  });
  it('the example from the real chest CT stays in the palette, and says it gives no verdict', () => {
    const c = byId('task:compare-example-ct')!;
    expect(c.action).toEqual({ kind: 'go', to: { view: 'evaluate', panel: 'new', sub: 'review?example=chest-ct' } });
    expect(c.description).toMatch(/too few for a verdict/);
    expect(flat('chest ct').some((x) => x.id === 'task:compare-example-ct')).toBe(true);
  });
});
