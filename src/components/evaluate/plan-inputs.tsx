/**
 * Small inputs the plan form's sections share. Each keeps what was typed in
 * its own state and hands the plan the value: a number (NaN while the text
 * is not one), or a list split at commas.
 */
import { useState } from 'react';
import { Field, Input } from '../ui/Input';

/** A number typed in a text box: the box keeps what was typed, the plan gets the number (NaN while it is not one). */
export function NumberInput({
  label,
  value,
  scale = 1,
  help,
  className,
  onValue,
}: {
  label: string;
  value: number;
  scale?: number;
  help?: string;
  className?: string;
  onValue(v: number): void;
}) {
  const [text, setText] = useState(Number.isFinite(value) ? String(Math.round(value * scale * 1e6) / 1e6) : '');
  return (
    <Field label={label} help={help} className={className}>
      <Input
        inputMode="decimal"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const v = e.target.value.trim() === '' ? NaN : Number(e.target.value.replace(',', '.'));
          onValue(v / scale);
        }}
      />
    </Field>
  );
}

/** A list typed as text, split at commas: "blur, fold" is ["blur", "fold"]. Empty items are dropped. */
export function ListInput({
  label,
  value,
  help,
  className,
  maxLength = 300,
  onValue,
}: {
  label: string;
  value: readonly string[];
  help?: string;
  className?: string;
  maxLength?: number;
  onValue(v: string[]): void;
}) {
  const [text, setText] = useState(value.join(', '));
  return (
    <Field label={label} help={help} className={className}>
      <Input
        value={text}
        maxLength={maxLength}
        onChange={(e) => {
          setText(e.target.value);
          onValue(
            e.target.value
              .split(',')
              .map((s) => s.trim())
              .filter((s) => s !== ''),
          );
        }}
      />
    </Field>
  );
}
