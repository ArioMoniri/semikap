export const PAGES: string[];
export function loadedResources(html: string, css?: string): string[];
export function pageProblems(out: string, page: string): string[];
export function buildSite(root: string, out: string): string;
