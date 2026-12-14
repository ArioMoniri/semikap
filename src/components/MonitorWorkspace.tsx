import { useId } from 'react';
import { useBenchmarkStore } from '../lib/state/benchmarkStore';
import { panelNav } from '../lib/ui/commands';
import type { NavState, PanelId } from '../lib/ui/workspace';
import { MonitoringPanel } from './MonitoringPanel';
import { LeftPanel } from './shell/LeftPanel';
import { SideNav } from './shell/SideNav';
import { PageHeader } from './ui/Panel';
import { NARROW_CONTENT, NARROW_MAIN } from '../lib/ui/narrow';
import { cn } from '../lib/ui/cn';

/** Page titles and hints come from the command registry, so the palette names them alike. */
const NAV = panelNav('monitor');

/** One line under each tab's title. */
const DESCRIPTIONS: Record<PanelId<'monitor'>, string> = {
  overview: 'The status of each model you monitor, from the exam records and alarms in this profile.',
  agreement: 'How often the AI result matches the reader over time, from exported exam records.',
  inputs: 'Whether the exams going into the model changed: scanner and protocol mix, and the images themselves.',
  alerts: 'Stop rules, what fired and what was decided. Every decision goes into the audit log.',
  subgroups: 'Agreement by scanner, site, sex and age band, to find where the model does worse.',
};

/**
 * Monitor (UX spec §3.4): watch a deployed model over time. Overview,
 * Agreement, Inputs, Alerts and Subgroups are views of one monitoring state
 * (MonitoringPanel), so switching tabs keeps the records, the runs and the
 * alarms. Keyed by profile: a switch never shows another profile's records.
 */
export function MonitorWorkspace({
  nav,
  hidden,
  onOpenPanel,
}: {
  nav: NavState;
  hidden: boolean;
  onOpenPanel(p: PanelId<'monitor'>): void;
}) {
  const tab = nav.panel.monitor ?? 'overview';
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const records = useBenchmarkStore((s) => s.records);
  const titleId = useId();
  const title = NAV.find((n) => n.id === tab)!.label;

  return (
    <main hidden={hidden} data-view="monitor" tabIndex={-1} className={cn('flex min-h-0 min-w-0 flex-1 outline-none', NARROW_MAIN)} aria-label="Monitor">
      <LeftPanel width={240} collapsed={nav.collapsed.monitor} label="Monitor navigation" stackWhenNarrow>
        <SideNav title="Monitor" items={NAV} value={tab} onChange={onOpenPanel} />
      </LeftPanel>
      <div className={cn('min-h-0 min-w-0 flex-1 overflow-y-auto bg-canvas', NARROW_CONTENT)}>
        <div role="region" aria-labelledby={titleId} className="mx-auto max-w-[1280px] px-6 py-5">
          <PageHeader title={title} description={DESCRIPTIONS[tab]} titleId={titleId} />
          <MonitoringPanel key={`monitoring-${profileId ?? ''}`} records={records} profileId={profileId} tab={tab} onTab={onOpenPanel} />
        </div>
      </div>
    </main>
  );
}
