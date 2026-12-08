import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/**
 * tailwind-merge only knows Tailwind's default theme. Teach it the keys
 * tailwind.config.js adds (tests/cn.test.ts has one case per key):
 * - font sizes: without this, a size from our scale (text-body) and a colour
 *   token (text-fg) look like two colours and the earlier one is dropped;
 * - shadow-overlay: otherwise read as a shadow colour, so it never replaces
 *   shadow-sm;
 * - bare `duration` (the 120 ms default): otherwise unknown and kept beside
 *   duration-200.
 * Colours, radii, spacing steps, weights and families already merge by
 * tailwind-merge's own validators.
 */
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: ['caption', 'body-sm', 'body', 'title', 'heading', 'display', 'metric'] }],
      shadow: [{ shadow: ['overlay'] }],
      duration: ['duration'],
    },
  },
});

/** Tailwind class composer used by every UI component (shadcn convention). */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
