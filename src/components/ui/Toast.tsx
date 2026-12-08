import { useCallback, useEffect, useState } from 'react';
import { Check, Copy, X } from 'lucide-react';
import { create } from 'zustand';
import { useAppStore } from '../../lib/state/store';
import { cn } from '../../lib/ui/cn';
import { Button } from './Button';

interface ToastAction {
  label: string;
  run(): void;
}

interface ToastOptions {
  /** One button, such as Undo; the toast closes when it is used. */
  action?: ToastAction;
  /** How long the toast stays, in ms (5 s by default). */
  durationMs?: number;
}

interface ToastItem extends ToastOptions {
  id: number;
  message: string;
  tone: 'neutral' | 'success';
}

interface ToastState {
  items: ToastItem[];
  push(message: string, tone?: ToastItem['tone'], opts?: ToastOptions): void;
  dismiss(id: number): void;
}

let nextId = 1;

const useToasts = create<ToastState>((set) => ({
  items: [],
  push: (message, tone = 'neutral', opts = {}) => set((s) => ({ items: [...s.items.slice(-3), { id: nextId++, message, tone, ...opts }] })),
  dismiss: (id) => set((s) => ({ items: s.items.filter((t) => t.id !== id) })),
}));

/** Announce something that finished (spec 5.9), with an optional action such as Undo. Errors go through pushError. */
// eslint-disable-next-line react-refresh/only-export-components
export function toast(message: string, tone: ToastItem['tone'] = 'neutral', opts?: ToastOptions): void {
  useToasts.getState().push(message, tone, opts);
}

const TOAST = 'pointer-events-auto w-[360px] rounded-md border border-line bg-panel p-3 text-body text-fg shadow-overlay';

function AutoDismiss({ item }: { item: ToastItem }) {
  const dismiss = useToasts((s) => s.dismiss);
  useEffect(() => {
    const t = window.setTimeout(() => dismiss(item.id), item.durationMs ?? 5000);
    return () => window.clearTimeout(t);
  }, [item.id, item.durationMs, dismiss]);
  return (
    <div role="status" className={cn(TOAST, 'flex items-start gap-2')}>
      <span className="flex-1">{item.message}</span>
      {item.action && (
        <Button
          variant="outline"
          size="xs"
          onClick={() => {
            dismiss(item.id);
            item.action!.run();
          }}
        >
          {item.action.label}
        </Button>
      )}
      <Button variant="ghost" size="icon-sm" aria-label="Dismiss" onClick={() => dismiss(item.id)}>
        <X />
      </Button>
    </div>
  );
}

/**
 * Toasts, bottom-right above the status bar. Notices dismiss after 5 s (or
 * their own time, such as 10 s for one with Undo); errors from the app store stay until dismissed and offer the stack
 * trace behind "Details".
 */
export function Toaster() {
  const items = useToasts((s) => s.items);
  const errors = useAppStore((s) => s.errors);
  const clearErrors = useAppStore((s) => s.clearErrors);
  return (
    <div className="pointer-events-none fixed bottom-8 right-3 z-50 flex flex-col items-end gap-2" aria-live="polite">
      {errors.length > 0 && (
        <div role="alert" aria-label="Errors" className={TOAST}>
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1 space-y-2">
              {errors.slice(-3).map((e, i) => (
                <div key={i} className="space-y-1">
                  <div className="break-words text-danger">{e.message}</div>
                  {e.stack && <Details stack={e.stack} />}
                </div>
              ))}
              {errors.length > 3 && <div className="text-body-sm text-muted">{errors.length - 3} earlier errors</div>}
            </div>
            <Button variant="ghost" size="icon-sm" aria-label="Dismiss errors" onClick={() => clearErrors()}>
              <X />
            </Button>
          </div>
        </div>
      )}
      {items.map((t) => (
        <AutoDismiss key={t.id} item={t} />
      ))}
    </div>
  );
}

function Details({ stack }: { stack: string }) {
  const [copied, setCopied] = useState(false);
  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(stack);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* the text stays selectable */
    }
  }, [stack]);
  return (
    <details className="text-body-sm">
      <summary className="cursor-pointer select-none text-muted hover:text-fg">Details</summary>
      <div className="mt-1 flex items-start gap-1">
        <pre className="max-h-40 flex-1 overflow-auto whitespace-pre-wrap break-all rounded-sm bg-raised p-1.5 font-mono text-caption text-muted">
          {stack}
        </pre>
        <Button variant="ghost" size="icon-sm" onClick={() => void copy()} aria-label={copied ? 'Copied' : 'Copy stack trace'}>
          {copied ? <Check /> : <Copy />}
        </Button>
      </div>
    </details>
  );
}
