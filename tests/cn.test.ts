import { describe, expect, it } from 'vitest';
import { cn } from '../src/lib/ui/cn';

describe('cn (class merge) knows the type scale', () => {
  it('keeps a colour and a size from the custom scale together', () => {
    expect(cn('text-fg', 'text-body').split(' ').sort()).toEqual(['text-body', 'text-fg']);
    expect(cn('text-body', 'text-muted').split(' ').sort()).toEqual(['text-body', 'text-muted']);
    expect(cn('text-caption text-subtle')).toBe('text-caption text-subtle');
    // Home's heading size (tailwind.config.js `display`).
    expect(cn('text-display', 'text-fg').split(' ').sort()).toEqual(['text-display', 'text-fg']);
  });

  it('lets a later size replace an earlier one', () => {
    expect(cn('text-body', 'text-caption')).toBe('text-caption');
    expect(cn('text-title', 'text-body-sm')).toBe('text-body-sm');
    expect(cn('text-display', 'text-title')).toBe('text-title');
  });

  it('lets a later colour replace an earlier one', () => {
    expect(cn('text-fg', 'text-danger')).toBe('text-danger');
  });
});

/**
 * One case per key the Tailwind config adds or replaces, so a later class
 * from our theme always replaces an earlier one of the same kind and never
 * drops a class of another kind.
 */
describe('cn knows every custom theme key', () => {
  it('colors: surface, text, line, accent and data tokens', () => {
    expect(cn('bg-canvas', 'bg-panel')).toBe('bg-panel');
    expect(cn('bg-raised', 'bg-accent-fill')).toBe('bg-accent-fill');
    expect(cn('text-muted', 'text-subtle')).toBe('text-subtle');
    expect(cn('border-line', 'border-line-strong')).toBe('border-line-strong');
    expect(cn('border-line', 'border-line-control')).toBe('border-line-control');
    expect(cn('bg-data-1', 'bg-data-ref')).toBe('bg-data-ref');
    expect(cn('stroke-data-2', 'stroke-subtle')).toBe('stroke-subtle');
  });

  it('fontSize: the six-step scale and its aliases', () => {
    expect(cn('text-metric', 'text-heading')).toBe('text-heading');
    expect(cn('text-xs', 'text-body')).toBe('text-body');
  });

  it('fontWeight', () => {
    expect(cn('font-medium', 'font-semibold')).toBe('font-semibold');
  });

  it('fontFamily', () => {
    expect(cn('font-sans', 'font-mono')).toBe('font-mono');
    expect(cn('font-mono', 'font-medium').split(' ').sort()).toEqual(['font-medium', 'font-mono']);
  });

  it('borderRadius', () => {
    expect(cn('rounded-sm', 'rounded-md')).toBe('rounded-md');
    expect(cn('rounded', 'rounded-full')).toBe('rounded-full');
  });

  it('spacing: the 4.5 and 13 steps', () => {
    expect(cn('h-7', 'h-13')).toBe('h-13');
    expect(cn('px-4.5', 'px-3')).toBe('px-3');
  });

  it('boxShadow: overlay is a shadow, not a shadow colour', () => {
    expect(cn('shadow-sm', 'shadow-overlay')).toBe('shadow-overlay');
    expect(cn('shadow-overlay', 'shadow-none')).toBe('shadow-none');
  });

  it('transitionDuration: the bare default and numeric steps', () => {
    expect(cn('duration', 'duration-200')).toBe('duration-200');
    expect(cn('duration-200', 'duration')).toBe('duration');
  });
});
