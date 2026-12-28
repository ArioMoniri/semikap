export function bundleNames(product: string, version: string): string[];
export function aliasNames(workflow: string, product: string, version: string): Set<string>;
export function releaseNotesNames(workflow: string): Set<string>;
export function latestLinks(text: string): string[];
export function checkDownloads(root: string, override?: { workflow?: string; readme?: string; site?: string; install?: string }): string[];
export function checkAssetList(root: string, listing: string): string[];
