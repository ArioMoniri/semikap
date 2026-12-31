import { useState } from 'react';
import { FileDown, X } from 'lucide-react';
import type { Study } from '../../../lib/plan/study';
import type { PageVersion } from '../../../lib/results/page';
import { buildEvaluationPdf } from '../../../lib/report/evaluation-pdf';
import { useFigureShelf } from '../../../lib/report/figure-shelf';
import { saveBytes } from '../../../lib/fs/filesystem';
import { asBytes } from '../../../types';
import { Button } from '../../ui/Button';

/**
 * Write the PDF evaluation report of the results shown (#379), on this
 * device: the hashes, the audit chain head, every number with its interval,
 * and the views added from Pathology with their scale bars and keys.
 */
export function ReportPdfButton({ study, computed, appVersion }: { study: Study; computed: { page: PageVersion; digest: string | null }[]; appVersion: string }) {
  const figures = useFigureShelf((s) => s.figures);
  const remove = useFigureShelf((s) => s.remove);
  const [note, setNote] = useState<string | null>(null);

  async function save() {
    const head = study.audit.at(-1) ?? null;
    const lock = study.versions.at(-1)?.lockSha256 ?? 'unlocked';
    const now = new Date().toISOString();
    const bytes = buildEvaluationPdf({
      title: study.versions.at(-1)?.plan.title ?? 'Locked study',
      generatedAt: now,
      appVersion,
      study: {
        id: study.id,
        versions: study.versions.map((v) => ({ version: v.version, planSha256: v.planSha256, lockSha256: v.lockSha256, lockedAt: v.lockedAt })),
        auditHead: head ? { seq: head.seq, hash: head.hash } : null,
      },
      results: computed,
      figures,
    });
    const saved = await saveBytes(asBytes(bytes), `tamias-evaluation-report__${lock.slice(0, 12)}__${now.slice(0, 19).replace(/:/g, '-')}.pdf`, 'PDF report', '.pdf');
    if (saved) setNote(`Saved the PDF report${figures.length ? ` with ${figures.length} figure${figures.length === 1 ? '' : 's'}` : ''}.`);
  }

  return (
    <div className="space-y-1.5 border-t border-line pt-3" data-result="report-pdf" data-testid="report-pdf">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => void save()}>
          <FileDown /> PDF report
        </Button>
        <span className="text-caption text-muted">
          {figures.length
            ? `With ${figures.length} view${figures.length === 1 ? '' : 's'} from Pathology.`
            : 'Add views from Pathology › Export › Add view to PDF report to include figures.'}
        </span>
      </div>
      {figures.length ? (
        <ul className="flex flex-wrap gap-1.5">
          {figures.map((f, i) => (
            <li key={f.id}>
              <Button size="xs" variant="ghost" onClick={() => remove(f.id)} aria-label={`Remove figure ${i + 1}`}>
                Figure {i + 1} <X />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {note ? (
        <p role="status" className="text-caption text-muted" data-testid="report-pdf-note">
          {note}
        </p>
      ) : null}
    </div>
  );
}
