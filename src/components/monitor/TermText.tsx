import { Fragment } from 'react';
import type { ConditionPart } from '../../lib/monitor/alert-rules';
import { Term } from '../ui/Term';

/** Plain words with each technical name once as a Term that explains itself (Alerts' conditions, Agreement's drift alarms). */
export function TermText({ parts }: { parts: readonly ConditionPart[] }) {
  return (
    <>
      {parts.map((p, i) =>
        typeof p === 'string' ? (
          <Fragment key={i}>{p}</Fragment>
        ) : (
          <Term key={i} id={p.term}>
            {p.text}
          </Term>
        )
      )}
    </>
  );
}
