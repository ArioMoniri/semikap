import { ChevronRight, Download, Link as LinkIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { PRESET_SAM_MODELS } from '../lib/sam/loader';
import { matchSamModelFiles, missingText, NO_MODEL_FILES, type HeldModelFiles, type MatchedModelFiles } from '../lib/sam/model-files';
import type { SamManifest } from '../lib/sam/types';
import { Button } from './ui/Button';
import { FilePicker } from './ui/FilePicker';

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

/** A SAM model chosen from disk, all three parts there. */
export interface LocalSamModel {
  manifest: SamManifest;
  encoderBytes: Uint8Array<ArrayBuffer>;
  decoderBytes: Uint8Array<ArrayBuffer>;
}

/**
 * Choosing a SAM checkpoint, the same in both Review viewers: one
 * recommended model with a Download button, the others under a closed
 * "Other SAM models", and model files from disk as a secondary button.
 * Licences are shown in full and are part of each button's name.
 */
export function SamModelChooser({
  intro,
  onDownload,
  onCustomUrl,
  onModelFiles,
  chooseFilesReopen,
}: {
  intro: ReactNode;
  /** A preset by id; for a "your own URL" preset the caller opens its form. */
  onDownload(id: string): void;
  onCustomUrl(): void;
  /** The manifest, encoder and decoder chosen from disk, once all three are there. */
  onModelFiles(model: LocalSamModel): void;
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

      <ModelFilesPicker onModelFiles={onModelFiles} reopen={chooseFilesReopen} />
    </div>
  );
}

const MODEL_ACCEPT = '.json,.onnx,.ort,application/json';

/**
 * "Choose model files": one dialog, opened by the person's click, takes the
 * manifest, the encoder and the decoder at once (lib/sam/model-files.ts).
 * A browser may refuse a file dialog a page opens without a fresh click, so
 * no second one opens by itself: what is missing is named, and "Choose the
 * missing file" opens the dialog again from a click.
 */
function ModelFilesPicker({ onModelFiles, reopen }: { onModelFiles(model: LocalSamModel): void; reopen?: string }) {
  const [held, setHeld] = useState<MatchedModelFiles | null>(null);

  const take = async (files: File[], before: HeldModelFiles) => {
    let chosen;
    try {
      chosen = await Promise.all(files.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
    } catch (e) {
      setHeld({ ...matchSamModelFiles([], before), problem: `The chosen files could not be read: ${(e as Error).message}` });
      return;
    }
    const m = matchSamModelFiles(chosen, before);
    if (m.manifest && m.encoder && m.decoder) {
      setHeld(null);
      onModelFiles({ manifest: m.manifest, encoderBytes: m.encoder, decoderBytes: m.decoder });
    } else {
      setHeld(m);
    }
  };

  return (
    <div className="space-y-1.5">
      <FilePicker
        label="SAM model files: the manifest, the encoder and the decoder"
        hideLabel
        multiple
        accept={MODEL_ACCEPT}
        buttonLabel="Choose model files"
        reopen={reopen}
        chosen={null}
        onFiles={(files) => void take(files, NO_MODEL_FILES)}
      />
      {held && (
        <div className="space-y-1.5 rounded-sm border border-line p-2" role="status">
          <p className="text-caption text-fg">{missingText(held.missing)}</p>
          {held.problem && <p className="text-caption text-warning">{held.problem}</p>}
          {held.unused.length > 0 && <p className="text-caption text-muted">Not used: {held.unused.join(', ')}.</p>}
          <FilePicker
            label="The missing model file"
            hideLabel
            multiple
            accept={MODEL_ACCEPT}
            buttonLabel={held.missing.length === 1 ? 'Choose the missing file' : 'Choose the missing files'}
            chosen={null}
            onFiles={(files) => void take(files, held)}
          />
        </div>
      )}
    </div>
  );
}
