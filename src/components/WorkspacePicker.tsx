/**
 * Local profile menu (top bar). No backend: a profile is a named on-device
 * workspace that namespaces the user's models, datasets and benchmark runs.
 * Gated profiles require a passphrase (verified against a local PBKDF2
 * verifier, never uploaded, never used to decrypt anything). Deleting a
 * profile removes its data from this computer (lib/state/profile-delete.ts).
 */

import { useEffect, useId, useRef, useState } from 'react';
import { Check, Lock, LogOut, Plus, Trash2 } from 'lucide-react';
import {
  listProfiles,
  createProfile,
  verifyPassphrase,
  setActiveProfileId,
  getProfile,
  type Profile,
} from '../lib/workspace/profiles';
import { listRecords } from '../lib/benchmark/store';
import { deleteProfileWhenAsked } from '../lib/workspace/delete-profile';
import { useBenchmarkStore } from '../lib/state/benchmarkStore';
import { confirmCloseStudy } from '../lib/ohif/session';
import { ActionButton, Button } from './ui/Button';
import { Input } from './ui/Input';
import { InlineMessage } from './ui/Panel';

/** Why the one profile, open now, has no Delete. */
const ONLY_PROFILE = 'The only profile can’t be deleted. Create another one first.';

export function WorkspacePicker() {
  const currentProfileId = useBenchmarkStore((s) => s.currentProfileId);
  const setCurrentProfile = useBenchmarkStore((s) => s.setCurrentProfile);
  const setRecords = useBenchmarkStore((s) => s.setRecords);
  const bump = useBenchmarkStore((s) => s.bump);
  const tick = useBenchmarkStore((s) => s.tick);

  const [open, setOpen] = useState(false);
  const onlyId = useId();
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [newName, setNewName] = useState('');
  const [newPass, setNewPass] = useState('');
  const [unlockId, setUnlockId] = useState<string | null>(null);
  const [unlockPass, setUnlockPass] = useState('');
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setProfiles(listProfiles());
  }, [open, tick]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const current = currentProfileId ? getProfile(currentProfileId) : null;

  /**
   * Leaving the profile closes its study and unloads its model
   * (lib/state/profile-switch.ts); ask first when segmentations would be lost.
   */
  function mayLeave(action: string): Promise<boolean> {
    return confirmCloseStudy(action);
  }

  /** `asked`: the caller already had the user confirm leaving (no second question). */
  async function activate(id: string, asked = false) {
    if (!asked && id !== currentProfileId && !(await mayLeave('Switch profiles'))) return;
    setActiveProfileId(id);
    setCurrentProfile(id);
    setRecords(await listRecords(id));
    setUnlockId(null);
    setUnlockPass('');
    setError(null);
    setOpen(false);
  }

  async function onSelect(p: Profile) {
    setError(null);
    if (p.hasPassphrase) {
      setUnlockId(p.id);
      return;
    }
    await activate(p.id);
  }

  async function onUnlock() {
    if (!unlockId) return;
    const ok = await verifyPassphrase(unlockId, unlockPass);
    if (!ok) {
      setError('Incorrect passphrase.');
      return;
    }
    await activate(unlockId);
  }

  async function onCreate() {
    setError(null);
    if (!(await mayLeave('Create a profile'))) return;
    try {
      const p = await createProfile(newName, newPass || undefined);
      setNewName('');
      setNewPass('');
      bump();
      await activate(p.id, true);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function onDelete(p: Profile) {
    setError(null);
    try {
      const deleted = await deleteProfileWhenAsked(p, {
        active: currentProfileId === p.id,
        leave: () => {
          setCurrentProfile(null);
          setRecords([]);
        },
      });
      if (!deleted) return;
    } catch (e) {
      setError(`Could not delete all of the profile's data: ${(e as Error).message}`);
    }
    bump();
    // Its row (and the button that asked) is gone: focus the menu's button.
    triggerRef.current?.focus();
  }

  async function signOut() {
    if (!(await mayLeave('Sign out'))) return;
    setCurrentProfile(null);
    setRecords([]);
    setOpen(false);
  }

  // The one profile, open now, is never deleted: that would leave no profile at all (#270).
  const onlyActive = (p: Profile) => profiles.length === 1 && p.id === currentProfileId;

  const initial = (current?.name ?? '?').trim().charAt(0).toUpperCase() || '?';

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-profile-picker=""
        aria-label={current ? `Profile: ${current.name}` : 'Choose a profile'}
        className="inline-flex h-7 items-center gap-2 rounded-sm px-1.5 text-body text-muted hover:bg-hover hover:text-fg"
      >
        <span
          aria-hidden="true"
          className="grid h-5 w-5 place-items-center rounded-full bg-raised text-caption font-semibold text-fg ring-1 ring-line"
        >
          {initial}
        </span>
        <span className="hidden max-w-[12ch] truncate sm:inline">{current ? current.name : 'No profile'}</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Profiles"
          className="absolute right-0 z-50 mt-1 w-72 rounded-md border border-line bg-panel text-fg shadow-overlay"
        >
          <div className="border-b border-line px-3 py-2">
            <div className="text-title font-semibold">Profiles</div>
            <p className="text-body-sm text-muted">
              Models and results are saved per profile on this computer. Add a passphrase if several people use it.
            </p>
          </div>
          <ul className="max-h-48 overflow-y-auto py-1">
            {profiles.length === 0 && <li className="px-3 py-2 text-body-sm text-muted">No profiles yet. Create one below.</li>}
            {profiles.map((p) => (
              <li key={p.id}>
                <div className="group flex h-8 items-center gap-2 px-3 hover:bg-hover">
                  <button
                    type="button"
                    onClick={() => void onSelect(p)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left text-body"
                  >
                    <span className="flex w-4 justify-center">
                      {p.id === currentProfileId ? (
                        <Check aria-label="Active" className="h-3.5 w-3.5 stroke-[1.5] text-accent" />
                      ) : p.hasPassphrase ? (
                        <Lock aria-label="Passphrase" className="h-3.5 w-3.5 stroke-[1.5] text-subtle" />
                      ) : null}
                    </span>
                    <span className="truncate">{p.name}</span>
                  </button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => void onDelete(p)}
                    aria-label={`Delete profile ${p.name}`}
                    title={onlyActive(p) ? ONLY_PROFILE : `Delete profile ${p.name}`}
                    disabled={onlyActive(p)}
                    aria-describedby={onlyActive(p) ? onlyId : undefined}
                    // Disabled here only for the reason: the menu's look stays as it is.
                    className="disabled:border-0 disabled:bg-transparent"
                  >
                    <Trash2 />
                  </Button>
                </div>
                {unlockId === p.id && (
                  <div className="flex items-center gap-1 px-3 pb-2">
                    <Input
                      type="password"
                      value={unlockPass}
                      onChange={(e) => setUnlockPass(e.target.value)}
                      placeholder="Passphrase"
                      aria-label={`Passphrase for ${p.name}`}
                      autoFocus
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void onUnlock();
                      }}
                    />
                    <Button variant="primary" onClick={() => void onUnlock()}>
                      Unlock
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
          {profiles.length === 1 && profiles[0]!.id === currentProfileId && (
            <p id={onlyId} className="px-3 pb-2 text-caption text-subtle">
              {ONLY_PROFILE}
            </p>
          )}
          <div className="space-y-1.5 border-t border-line p-3">
            <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New profile name" aria-label="New profile name" />
            <Input
              type="password"
              value={newPass}
              onChange={(e) => setNewPass(e.target.value)}
              placeholder="Passphrase (optional)"
              aria-label="Passphrase for the new profile (optional)"
            />
            <ActionButton
              variant="secondary"
              className="w-full"
              wrapperClassName="flex w-full flex-col items-stretch"
              onClick={() => void onCreate()}
              disabled={!newName.trim()}
              reason="Type a name for the new profile first."
            >
              <Plus /> Create profile
            </ActionButton>
            {error && <InlineMessage tone="danger">{error}</InlineMessage>}
          </div>
          {current && (
            <div className="border-t border-line p-1">
              <Button variant="ghost" className="w-full justify-start" onClick={() => void signOut()}>
                <LogOut /> Sign out of {current.name}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
