import { shellShortcuts } from '../../lib/ui/shortcuts';
import { Dialog } from '../ui/Dialog';
import { IS_MAC } from './useNav';

function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="inline-flex items-center gap-1">
      {keys.map((k, i) => (
        <kbd
          key={i}
          className="inline-flex h-5 min-w-5 items-center justify-center rounded-sm border border-line-control bg-raised px-1.5 font-sans text-caption text-fg"
        >
          {k}
        </kbd>
      ))}
    </span>
  );
}

/**
 * Keyboard shortcuts (UX spec §3.6): opened with `?` anywhere outside a text
 * field, from Settings › Keyboard, or from the command palette.
 */
export function ShortcutsDialog({ onClose }: { onClose(): void }) {
  return (
    <Dialog
      title="Keyboard shortcuts"
      description={
        IS_MAC
          ? 'The workspace keys work while the viewer has focus too.'
          : 'Plain Alt+digit stays with the browser. The workspace keys work while the viewer has focus too.'
      }
      onClose={onClose}
    >
      <table className="w-full text-body-sm" aria-label="Keyboard shortcuts">
        <thead className="sr-only">
          <tr>
            <th scope="col">Keys</th>
            <th scope="col">Action</th>
          </tr>
        </thead>
        <tbody>
          {shellShortcuts(IS_MAC).map((s) => (
            <tr key={s.what} className="border-b border-line last:border-b-0">
              <td className="whitespace-nowrap py-1.5 pr-4 align-top">
                <Keys keys={s.keys} />
              </td>
              <td className="py-1.5 text-fg">{s.what}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Dialog>
  );
}
