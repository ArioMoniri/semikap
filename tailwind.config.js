import animate from 'tailwindcss-animate';

/**
 * Design tokens (docs/design: TAMIAS shell spec, section 4). Colours are CSS
 * variables defined in src/index.css for the dark (default) and light themes;
 * Tailwind only maps names to them, so one class works in both themes.
 */
const token = (name) => `rgb(var(--${name}) / <alpha-value>)`;

/** Six type steps: [size, line height]. Legacy names alias onto the scale. */
const caption = ['11px', { lineHeight: '16px' }];
const bodySm = ['12px', { lineHeight: '16px' }];
const body = ['13px', { lineHeight: '20px' }];
const title = ['14px', { lineHeight: '20px' }];
const heading = ['18px', { lineHeight: '24px' }];
const metric = ['20px', { lineHeight: '24px' }];
/** Page hero, Home only (UX spec §10: 22 / 28). Not part of the shell scale. */
const display = ['22px', { lineHeight: '28px' }];

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    fontSize: {
      caption,
      'body-sm': bodySm,
      body,
      title,
      heading,
      metric,
      display,
      // Aliases so code outside the shell (pathology panels) lands on the scale.
      xs: bodySm,
      sm: body,
      base: title,
      lg: heading,
      xl: metric,
      '2xl': metric,
    },
    fontFamily: {
      sans: [
        '"Inter Variable"',
        'Inter',
        'system-ui',
        '-apple-system',
        '"Segoe UI"',
        'Roboto',
        '"Helvetica Neue"',
        'Arial',
        'sans-serif',
      ],
      mono: ['"JetBrains Mono"', '"SF Mono"', 'ui-monospace', 'Menlo', 'Consolas', 'monospace'],
    },
    fontWeight: {
      normal: '400',
      medium: '500',
      semibold: '600',
      // No 700 in the shell: bold maps to semibold.
      bold: '600',
    },
    borderRadius: {
      none: '0',
      sm: '4px',
      DEFAULT: '4px',
      md: '6px',
      lg: '8px',
      full: '9999px',
    },
    extend: {
      colors: {
        canvas: token('bg-canvas'),
        viewer: token('bg-viewer'),
        panel: token('bg-panel'),
        raised: token('bg-raised'),
        hover: token('bg-hover'),
        line: { DEFAULT: token('border'), strong: token('border-strong'), control: token('border-control') },
        fg: token('text'),
        muted: token('text-muted'),
        subtle: token('text-subtle'),
        accent: {
          DEFAULT: token('accent'),
          fill: token('accent-fill'),
          'fill-hover': token('accent-fill-hover'),
          soft: 'var(--accent-soft)',
          contrast: token('accent-contrast'),
        },
        success: token('success'),
        warning: token('warning'),
        danger: token('danger'),
        focus: token('focus'),
        // Model / series colours for charts, assigned in registry order.
        data: {
          1: token('data-1'),
          2: token('data-2'),
          3: token('data-3'),
          4: token('data-4'),
          5: token('data-5'),
          6: token('data-6'),
          ref: token('data-ref'),
        },
      },
      borderColor: { DEFAULT: token('border') },
      spacing: { 4.5: '18px', 13: '52px' },
      /*
       * Page widths. Every full-width page (Home, Evaluate, Monitor, Library,
       * Settings) starts at the same left edge, next to its navigation, and
       * stops at one of these widths; none is centred in the window.
       */
      maxWidth: { page: '1200px', 'page-narrow': '880px' },
      boxShadow: { overlay: 'var(--shadow-overlay)' },
      keyframes: {
        indeterminate: {
          from: { transform: 'translateX(-100%)' },
          to: { transform: 'translateX(300%)' },
        },
        // Clipped while it moves (clip-path, not overflow: a clipped box cannot be scrolled, #274).
        'accordion-down': {
          from: { height: '0', clipPath: 'inset(0)' },
          to: { height: 'var(--radix-collapsible-content-height)', clipPath: 'inset(0)' },
        },
        'accordion-up': {
          from: { height: 'var(--radix-collapsible-content-height)', clipPath: 'inset(0)' },
          to: { height: '0', clipPath: 'inset(0)' },
        },
      },
      animation: {
        indeterminate: 'indeterminate 1.4s ease-in-out infinite',
        'accordion-down': 'accordion-down 120ms ease-out',
        'accordion-up': 'accordion-up 120ms ease-out',
      },
      transitionDuration: { DEFAULT: '120ms' },
    },
  },
  plugins: [animate],
};
