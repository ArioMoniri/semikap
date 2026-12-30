/**
 * The plan's declared prevalences (#288 E10): at each, the results give PPV
 * and NPV from the study's sensitivity and specificity, as secondary
 * results. Each has a short label, a value in percent and a source note.
 * Declared before the lock; changing them afterwards is an amendment. With
 * none declared, the plan has no `prevalences` key at all, so it hashes as
 * a plan made before this field existed.
 */
import { useState } from 'react';
import type { AnalysisPlan, DeclaredPrevalence } from '../../lib/plan/plan';
import { Button } from '../ui/Button';
import { Field, Input } from '../ui/Input';

const MAX = 5;

/** The plan with these prevalences, or with the key left out when there are none. */
function withPrevalences(plan: AnalysisPlan, list: DeclaredPrevalence[]): AnalysisPlan {
  const { prevalences: _old, ...rest } = plan;
  return list.length > 0 ? { ...rest, prevalences: list } : rest;
}

/** A percent typed in a text box: the box keeps the text, the plan gets the proportion (NaN while it is not a number). */
function PercentInput({ label, value, onValue }: { label: string; value: number; onValue(v: number): void }) {
  const [text, setText] = useState(Number.isFinite(value) ? String(Number((value * 100).toPrecision(6))) : '');
  return (
    <Field label={label} className="w-36">
      <Input
        inputMode="decimal"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const v = e.target.value.trim() === '' ? NaN : Number(e.target.value.replace(',', '.'));
          onValue(v / 100);
        }}
      />
    </Field>
  );
}

export function PrevalenceInput({ plan, onChange }: { plan: AnalysisPlan; onChange(p: AnalysisPlan): void }) {
  const list = plan.prevalences ?? [];
  // Rows keep their own keys, so a removed row does not hand its typed text to the next one.
  const [keys, setKeys] = useState<number[]>(() => list.map((_, i) => i));
  const [next, setNext] = useState(list.length);
  const put = (i: number, patch: Partial<DeclaredPrevalence>) => onChange(withPrevalences(plan, list.map((d, j) => (j === i ? { ...d, ...patch } : d))));
  return (
    <div className="space-y-2 md:col-span-4" data-testid="plan-prevalences">
      <p className="text-body-sm text-muted">
        Declared prevalences (optional). PPV and NPV are also given at each one, from this study’s sensitivity and specificity, as secondary results. A prevalence is
        taken from the plan, never estimated from the study; name where it comes from.
      </p>
      {list.map((d, i) => (
        <div key={keys[i] ?? i} className="flex flex-wrap items-end gap-3" data-testid="plan-prevalence">
          <Field label={`Prevalence ${i + 1}: label`} className="w-44">
            <Input value={d.label} maxLength={40} onChange={(e) => put(i, { label: e.target.value })} />
          </Field>
          <PercentInput label={`Prevalence ${i + 1} in percent`} value={d.value} onValue={(v) => put(i, { value: v })} />
          <Field label={`Prevalence ${i + 1}: source`} className="min-w-0 flex-1">
            <Input value={d.source} maxLength={300} onChange={(e) => put(i, { source: e.target.value })} />
          </Field>
          <Button
            variant="secondary"
            size="xs"
            onClick={() => {
              setKeys(keys.filter((_, j) => j !== i));
              onChange(withPrevalences(plan, list.filter((_, j) => j !== i)));
            }}
          >
            Remove prevalence {i + 1}
          </Button>
        </div>
      ))}
      {list.length < MAX && (
        <Button
          variant="secondary"
          size="xs"
          onClick={() => {
            setKeys([...keys, next]);
            setNext(next + 1);
            onChange(withPrevalences(plan, [...list, { label: '', value: NaN, source: '' }]));
          }}
        >
          Add a declared prevalence
        </Button>
      )}
    </div>
  );
}
