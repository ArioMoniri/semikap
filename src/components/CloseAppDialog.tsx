import { useCloseAsk } from '../lib/desktop/close-guard';
import { ConfirmDialog } from './ui/Dialog';

/**
 * The desktop window's close question (lib/desktop/close-guard.ts), shown
 * in the app: Close Tamias closes the window, Cancel (or Esc) keeps it open.
 */
export function CloseAppDialog() {
  const question = useCloseAsk((s) => s.question);
  const answer = useCloseAsk((s) => s.answer);
  if (!question || !answer) return null;
  return (
    <ConfirmDialog
      title={question.title}
      description={question.description}
      confirmLabel={question.confirmLabel}
      onConfirm={() => answer(true)}
      onClose={() => answer(false)}
    />
  );
}
