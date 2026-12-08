export interface PackFile {
  url: string;
  size: number;
}

export interface OfflinePack {
  viewer: PackFile[];
  runtime: PackFile[];
  foundation: PackFile[];
}

/** The files "Make available offline" fetches, from the build output. */
export function buildOfflinePack(dirs: { ohifDir: string; assetsDir: string }): OfflinePack;
