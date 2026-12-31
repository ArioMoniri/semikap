/**
 * Review › Pathology › Run › Model › Get a model (issue #372): the pathology
 * model catalogue, with each model's licence, resolution and how to get it.
 *
 *  - one-click models: downloaded from huggingface.co, checked against the
 *    pinned size and SHA-256, added to Library and loaded;
 *  - models published as PyTorch weights: the export command to run on this
 *    computer, then Add a model… with the files it writes;
 *  - non-commercial or no-derivatives models: locked until the user accepts
 *    the licence (per profile and revision).
 *
 * The Hugging Face token field is for gated or private repositories. The
 * token is never shown again, logged or stored in the page's storage
 * (lib/foundation/hf-token.ts).
 */

import { useCallback, useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { CollapsibleSection } from '../ui/Collapsible';
import { Button } from '../ui/Button';
import { Checkbox, Field, Input } from '../ui/Input';
import { InlineMessage } from '../ui/Panel';
import { Progress } from '../ui/Progress';
import { Tag } from '../ui/Tag';
import { ExternalLink } from '../ExternalLink';
import {
  PATHOLOGY_CATALOGUE,
  acceptanceKey,
  catalogueLicenceGate,
  exportCommand,
  whereItRuns,
  type PathologyCatalogueEntry,
} from '../../lib/pathology/model-catalog';
import { getCatalogueModel, sourceOf } from '../../lib/pathology/catalog-download';
import { listLicenseAcks, setLicenseAckKey } from '../../lib/foundation/license-ack';
import { forgetToken, heldToken, loadToken, saveToken, withoutToken, type TokenPlace } from '../../lib/foundation/hf-token';
import { addPathologyModel } from '../../lib/registry/library-actions';
import { isTauri } from '../../lib/desktop/updater';
import type { PathologyModelRecord } from '../../lib/pathology/model-record';

function licenceTags(e: PathologyCatalogueEntry): string[] {
  const l = e.licence;
  return [l.name, ...(l.nonCommercial ? ['non-commercial'] : []), ...(l.noDerivatives ? ['no derivatives'] : []), ...(l.gated ? ['gated'] : [])];
}

function TokenField({ profileId }: { profileId: string }) {
  const [value, setValue] = useState('');
  const [keychain, setKeychain] = useState(isTauri());
  const [place, setPlace] = useState<TokenPlace | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setPlace(null);
    void loadToken(profileId).then((t) => live && setPlace(t?.place ?? null));
    return () => {
      live = false;
    };
  }, [profileId]);
  const save = async () => {
    setMessage(null);
    try {
      const where = await saveToken(profileId, value, { keychain });
      setPlace(where);
      setValue('');
      if (keychain && where === 'session') setMessage('No keychain answered: the token is kept for this session only.');
    } catch (e) {
      setMessage(withoutToken((e as Error).message, value));
    }
  };
  return (
    <div className="space-y-1.5" data-testid="hf-token">
      <Field
        label="Hugging Face access token (gated or private models)"
        help={
          place
            ? place === 'keychain'
              ? 'A token is kept in this computer\'s keychain for this profile.'
              : 'A token is kept in memory for this session; it is gone when the app closes.'
            : 'Sent only to huggingface.co. Never shown again, logged or saved in the page\'s storage.'
        }
      >
        <Input
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={place ? 'A token is set' : 'hf_…'}
          data-testid="hf-token-input"
        />
      </Field>
      {isTauri() && <Checkbox checked={keychain} onChange={(e) => setKeychain(e.target.checked)} label="Keep in this computer's keychain" />}
      <div className="flex gap-2">
        <Button size="xs" onClick={() => void save()} disabled={!value.trim()} data-testid="hf-token-save">
          Use token
        </Button>
        {place && (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void forgetToken(profileId).then(() => setPlace(null))}
            data-testid="hf-token-forget"
          >
            Forget token
          </Button>
        )}
      </div>
      {message && <InlineMessage tone="warning">{message}</InlineMessage>}
    </div>
  );
}

function EntryRow({
  entry,
  profileId,
  accepted,
  onAccept,
  onLoaded,
}: {
  entry: PathologyCatalogueEntry;
  profileId: string;
  accepted: readonly string[];
  onAccept(on: boolean): void;
  onLoaded(m: PathologyModelRecord): void;
}) {
  const gate = catalogueLicenceGate(entry, accepted);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const l = entry.licence;
  const get = useCallback(async () => {
    if (entry.kind !== 'download') return;
    setError(null);
    setProgress(0);
    const token = heldToken(profileId);
    try {
      const record = await getCatalogueModel(entry, { accepted, token, onProgress: (n, t) => setProgress(n / t) });
      await addPathologyModel(profileId, record, undefined, sourceOf(entry));
      onLoaded(record);
    } catch (e) {
      setError(withoutToken((e as Error).message, token));
    } finally {
      setProgress(null);
    }
  }, [accepted, entry, onLoaded, profileId]);

  return (
    <li className="space-y-1 border-t border-line pt-2 first:border-t-0 first:pt-0" data-testid={`catalogue-${entry.id}`}>
      <div className="font-medium text-fg">
        {entry.name} <span className="font-normal text-muted">{entry.version}</span>
      </div>
      <div className="text-body-sm text-muted">{entry.summary}</div>
      <div className="text-caption text-muted">
        {entry.mpp} µm/px · patch {entry.patch.join(' × ')}
        {entry.kind === 'download' ? ` · SHA-256 ${entry.onnx.sha256.slice(0, 12)}…` : ` · runs in the ${whereItRuns(entry)}`}
      </div>
      <div className="flex flex-wrap items-center gap-1" data-testid="catalogue-licence">
        {licenceTags(entry).map((t) => (
          <Tag key={t}>{t}</Tag>
        ))}
        <ExternalLink href={l.url} className="text-caption text-accent underline">
          licence
        </ExternalLink>
      </div>
      <div className="text-caption text-muted">
        {l.terms} Read on {l.checked} at {l.url}.{l.data ? ` Training data: ${l.data.name}.` : ''}
      </div>
      {gate.needsAcceptance && (
        <Checkbox
          checked={gate.accepted}
          onChange={(e) => onAccept(e.target.checked)}
          label={`I have read the ${l.name} licence and will use ${entry.name} only for non-commercial research, without sharing it or anything made from it`}
          data-testid="catalogue-accept"
        />
      )}
      {entry.kind === 'download' ? (
        <div className="space-y-1">
          <Button size="xs" onClick={() => void get()} disabled={!gate.canDownload || progress !== null} data-testid="catalogue-get">
            <Download aria-hidden="true" className="h-3.5 w-3.5" />
            Get ({Math.round(entry.onnx.bytes / 1e6)} MB from huggingface.co)
          </Button>
          {progress !== null && <Progress value={progress * 100} aria-label={`Downloading ${entry.name}`} />}
        </div>
      ) : gate.canExport ? (
        <div className="space-y-1 text-caption text-muted" data-testid="catalogue-export">
          <div>Published as PyTorch weights. Export it on this computer{l.gated ? ' (accept its terms on huggingface.co first)' : ''}, then Add a model… with the files written:</div>
          <code className="block select-all break-all rounded-sm bg-raised px-1.5 py-1 font-mono text-fg">{exportCommand(entry)}</code>
        </div>
      ) : (
        <div className="text-caption text-muted">Accept the licence to see how to get this model.</div>
      )}
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
    </li>
  );
}

export function PathologyModelCatalog({ onLoaded }: { onLoaded(m: PathologyModelRecord): void }) {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const [accepted, setAccepted] = useState<string[]>([]);
  useEffect(() => setAccepted(profileId ? listLicenseAcks(profileId) : []), [profileId]);
  if (!profileId) return null;
  return (
    <CollapsibleSection title="Get a model" trailing={`${PATHOLOGY_CATALOGUE.length} listed`} data-testid="pathology-model-catalogue">
      <div className="space-y-3">
        <ul className="space-y-2">
          {PATHOLOGY_CATALOGUE.map((e) => (
            <EntryRow
              key={e.id}
              entry={e}
              profileId={profileId}
              accepted={accepted}
              onAccept={(on) => setAccepted(setLicenseAckKey(profileId, acceptanceKey(e), on))}
              onLoaded={onLoaded}
            />
          ))}
        </ul>
        <TokenField profileId={profileId} />
      </div>
    </CollapsibleSection>
  );
}
