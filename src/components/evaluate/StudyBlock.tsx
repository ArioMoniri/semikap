import { useId, type ReactNode } from 'react';

/** A titled block of the Product evaluation page (#258). */
export function StudyBlock({
  title,
  description,
  children,
  testId,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="rounded-sm border border-line bg-panel" data-testid={testId}>
      <div className="border-b border-line px-3 py-2">
        <h2 id={id} className="text-title font-semibold text-fg">
          {title}
        </h2>
        {description && <p className="text-body-sm text-muted">{description}</p>}
      </div>
      <div className="space-y-3 p-3">{children}</div>
    </section>
  );
}
