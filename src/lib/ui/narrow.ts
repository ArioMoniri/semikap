/**
 * Pages with a section list on the left and Details on the right (Library,
 * Evaluate, Monitor) become one column below 1024 px: the section list on top
 * as a row, the page at full width, Details under it, and the whole page
 * scrolls. Side by side, the two fixed columns (240 + 320 px) left a phone
 * about 70 px for the page and covered its buttons. Review and Pathology keep
 * their own drawers.
 */
export const NARROW_MAIN = 'max-lg:flex-col max-lg:overflow-y-auto';
/** The page's own scroll area: in one column the whole page scrolls instead. */
export const NARROW_CONTENT = 'max-lg:flex-none max-lg:overflow-visible';
