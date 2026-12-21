import { useAsk } from '../lib/ui/ask';
import { ConfirmDialog } from './ui/Dialog';

/**
 * The question `ask` (lib/ui/ask.ts) put on screen: the action button goes
 * ahead, Cancel (or Esc) changes nothing.
 */
export function AskDialog() {
  const question = useAsk((s) => s.question);
  const answer = useAsk((s) => s.answer);
  const seq = useAsk((s) => s.seq);
  if (!question || !answer) return null;
  return (
    <ConfirmDialog
      key={seq}
      questionId={question.id}
      title={question.title}
      description={question.description}
      confirmLabel={question.confirmLabel}
      onConfirm={() => answer(true)}
      onClose={() => answer(false)}
    />
  );
}
