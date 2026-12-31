export interface DicomwebServerConfig {
  name: string;
  url: string;
}
export function checkServerEntry(entry: unknown, i: number): DicomwebServerConfig;
export function configuredDicomwebServers(
  env: Record<string, string | undefined>,
  readFile: (path: string) => string
): DicomwebServerConfig[];
export function withDicomwebConnectSources(html: string, servers: DicomwebServerConfig[]): string;
