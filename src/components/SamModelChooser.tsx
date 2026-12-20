import { ChevronRight, Download, FolderOpen, Link as LinkIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { PRESET_SAM_MODELS } from '../lib/sam/loader';
import { Button } from './ui/Button';

/** The checkpoint offered first (UX spec §3.2): the smallest download. */
const RECOMMENDED_ID = 'sam2-tiny';

type Preset = (typeof PRESET_SAM_MODELS)[number];

function describe(preset: Preset) {
  const byo = preset.manifest.encoder.url === null;
  const mb = ((preset.approxBytesEncoder + preset.approxBytesDecoder) / (1024 * 1024)).toFixed(0);
  const size = byo ? 'Your own URL' : `${mb} MB`;
  const licence = preset.manifest.license;
  const action = byo ? 'Set up' : 'Download';
  return {
    byo,
    detail: `${size} · ${licence}`,
    label: `${action} ${preset.manifest.name} (${byo ? 'your own URL' : `${mb} MB`}, licence: ${licence})`,
    title: byo ? `Opens the form for your own encoder and decoder URLs. Licence: ${licence}` : `Download about ${mb} MB. Licence: ${licence}`,
    action,
  };
}

/**
 * Choosing a SAM checkpoint, the same in both Review viewers: one
 * recommended model with a Download button, the others under a closed
 * "Other SAM models", and model files from disk as a secondary link.
 * Licences are shown in full and are part of each button's name.
 */
export function SamModelChooser({
  intro,
  onDownload,
  onCustomUrl,
  onChooseFiles,
  chooseFilesReopen,
}: {
  intro: ReactNode;
  /** A preset by id; for a "your own URL" preset the caller opens its form. */
  onDownload(id: string): void;
  onCustomUrl(): void;
  onChooseFiles(): void;
  /** `data-reopen` target, so "Open again…" can focus the files link. */
  chooseFilesReopen?: string;
}) {
  const recommended = PRESET_SAM_MODELS.find((p) => p.id === RECOMMENDED_ID) ?? PRESET_SAM_MODELS[0]!;
  const others = PRESET_SAM_MODELS.filter((p) => p !== recommended);
  const rec = describe(recommended);

  return (
    <div className="space-y-2.5 text-body-sm">
      <p className="text-muted">{intro}</p>

      <div className="space-y-1.5 rounded-sm border border-line p-2" role="group" aria-label="Recommended SAM model">
        <div className="text-caption text-muted">Recommended</div>
        <div className="flex items-start gap-2">
          <span className="min-w-0 flex-1">
            <span className="block text-body text-fg">{recommended.manifest.name}</span>
            <span className="block break-words text-caption text-muted">
              {rec.detail} · the smallest and quickest
            </span>
          </span>
          <Button
            variant="primary"
            size="sm"
            onClick={() => onDownload(recommended.id)}
            aria-label={rec.label}
            title={rec.title}
          >
            <Download /> {rec.action}
          </Button>
        </div>
      </div>

      <details className="group">
        <summary className="flex h-7 cursor-pointer list-none items-center gap-1.5 rounded-sm px-1 text-body text-fg hover:bg-hover [&::-webkit-details-marker]:hidden">
          <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 text-subtle transition-transform group-open:rotate-90" />
          Other SAM models ({others.length})
        </summary>
        <ul className="mt-1 divide-y divide-line" aria-label="Other SAM models">
          {others.map((preset) => {
            const d = describe(preset);
            return (
              <li key={preset.id} className="flex items-start gap-2 px-1 py-1.5">
                <span className="min-w-0 flex-1">
                  <span className="block text-body text-fg">{preset.manifest.name}</span>
                  <span className="block break-words text-caption text-muted">{d.detail}</span>
                </span>
                <Button size="xs" onClick={() => onDownload(preset.id)} aria-label={d.label} title={d.title}>
                  {d.byo ? <LinkIcon /> : <Download />} {d.action}
                </Button>
              </li>
            );
          })}
        </ul>
        {/* Wraps in a narrow panel instead of running past its edge (#153 F-25). */}
        <Button variant="ghost" size="sm" className="mt-1 h-auto min-h-7 max-w-full whitespace-normal py-1 text-left" onClick={onCustomUrl}>
          <LinkIcon /> Use your own encoder and decoder URLs
        </Button>
      </details>

      <Button
        variant="ghost"
        size="sm"
        className="text-accent underline underline-offset-2"
        onClick={onChooseFiles}
        data-reopen={chooseFilesReopen}
      >
        <FolderOpen /> Choose model files
      </Button>
    </div>
  );
}
