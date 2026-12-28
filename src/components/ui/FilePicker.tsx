import { useId, useRef, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { FolderOpen, Upload } from 'lucide-react';
import { cn } from '../../lib/ui/cn';
import { Button } from './Button';

/**
 * File picker (spec 5.2): a visible label, a "Choose file…" button, the
 * chosen file's name (before one is picked, "No file chosen" for screen
 * readers only) and help text. The native
 * <input type="file"> is visually hidden and out of the tab order; it keeps
 * its label (so tests and assistive tech can still reach it by name) and is
 * reset after every change, so choosing the same file again re-reads it.
 * The wrapper is positioned so the hidden input stays inside it.
 */
export function FilePicker({
  label,
  inputLabel,
  help,
  onFiles,
  accept,
  multiple,
  directory,
  disabled,
  buttonLabel,
  hideLabel,
  className,
  testId,
  chosen,
  reopen,
  actions,
  primary,
  refused,
}: {
  /** Visible field label. */
  label: ReactNode;
  /** Accessible name of the hidden input, when it differs from a non-text label. */
  inputLabel?: string;
  help?: ReactNode;
  onFiles(files: File[]): void;
  accept?: string;
  multiple?: boolean;
  /** Pick a whole folder (webkitdirectory). */
  directory?: boolean;
  disabled?: boolean;
  buttonLabel?: string;
  /** Keep the label for assistive tech only (the surrounding heading says it). */
  hideLabel?: boolean;
  className?: string;
  /** data-testid for the hidden input (e2e drives it with setInputFiles). */
  testId?: string;
  /** Override the shown file name, e.g. null after the parent clears its state. */
  chosen?: string | null;
  /** `data-reopen` on the button, so a palette command can focus it. */
  reopen?: string;
  /** More buttons on the button's line (such as "Load example"), above the help text. */
  actions?: ReactNode;
  /** The panel's main action (an empty state's one way forward): the primary button style. */
  primary?: boolean;
  /** The chosen file was read and refused: its name is marked so, not shown like an accepted one. */
  refused?: boolean;
}) {
  const ids = { input: useId(), label: useId(), status: useId(), help: useId() };
  const input = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const shown = chosen !== undefined ? chosen : picked;
  const text = buttonLabel ?? (directory ? 'Choose folder…' : multiple ? 'Choose files…' : 'Choose file…');
  const folderAttrs = (directory ? { webkitdirectory: '', directory: '' } : {}) as InputHTMLAttributes<HTMLInputElement>;

  return (
    // `relative` contains the visually hidden (position: absolute) input. Without
    // a positioned ancestor it is placed against the page, below the fold of
    // a scrolled panel, and makes the whole document scrollable (#58).
    <div className={cn('relative flex min-w-0 flex-col gap-1', className)}>
      <label htmlFor={ids.input} id={ids.label} className={hideLabel ? 'sr-only' : 'text-body-sm text-muted'}>
        {label}
      </label>
      <input
        ref={input}
        id={ids.input}
        type="file"
        className="sr-only"
        tabIndex={-1}
        accept={accept}
        multiple={multiple || directory}
        disabled={disabled}
        aria-label={inputLabel}
        data-testid={testId}
        {...folderAttrs}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          if (files.length === 0) return;
          const folder = directory ? files[0]!.webkitRelativePath.split('/')[0] : '';
          setPicked(
            files.length === 1
              ? files[0]!.name
              : `${folder ? `${folder}: ` : ''}${files.length} files`
          );
          onFiles(files);
        }}
      />
      <div className="flex min-w-0 items-center gap-2">
        <Button
          variant={primary ? 'primary' : 'secondary'}
          disabled={disabled}
          data-reopen={reopen}
          onClick={() => input.current?.click()}
          aria-describedby={[ids.label, ids.status, help ? ids.help : ''].filter(Boolean).join(' ')}
        >
          {directory ? <FolderOpen /> : <Upload />}
          {text}
        </Button>
        <span
          id={ids.status}
          // Until a file is picked the status is for screen readers only: a visible
          // "No file chosen" beside every import button is noise.
          className={cn('min-w-0 truncate text-body-sm', !shown ? 'sr-only' : refused ? 'text-danger' : 'text-fg')}
          title={shown ? (refused ? `${shown}: refused` : shown) : undefined}
          data-refused={shown && refused ? '' : undefined}
        >
          {shown ? (
            refused ? (
              <>
                <span className="line-through">{shown}</span>: refused
              </>
            ) : (
              shown
            )
          ) : directory ? (
            'No folder chosen'
          ) : (
            'No file chosen'
          )}
        </span>
        {actions}
      </div>
      {help && (
        <span id={ids.help} className="text-caption text-subtle">
          {help}
        </span>
      )}
    </div>
  );
}
