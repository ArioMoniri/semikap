import { describe, expect, it } from 'vitest';
import { cn } from '../src/lib/ui/cn';

describe('cn (class merge) knows the type scale', () => {
  it('keeps a colour and a size from the custom scale together', () => {
    expect(cn('text-fg', 'text-body').split(' ').sort()).toEqual(['text-body', 'text-fg']);
    expect(cn('text-body', 'text-muted').split(' ').sort()).toEqual(['text-body', 'text-muted']);
    expect(cn('text-caption text-subtle')).toBe('text-caption text-subtle');
  });

  it('lets a later size replace an earlier one', () => {
    expect(cn('text-body', 'text-caption')).toBe('text-caption');
    expect(cn('text-title', 'text-body-sm')).toBe('text-body-sm');
  });

  it('lets a later colour replace an earlier one', () => {
    expect(cn('text-fg', 'text-danger')).toBe('text-danger');
  });
});
