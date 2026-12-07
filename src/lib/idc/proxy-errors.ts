/**
 * Why the IDC image proxy (proxy.imaging.datacommons.cancer.gov) did not
 * deliver a series, in words the user can act on. Used by the pre-flight
 * check before a series opens (src/lib/idc/dicomweb.ts) and by the bridge
 * when the viewer's own DICOMweb requests fail (src/lib/ohif/bridge.ts).
 */

export type ProxyFailureKind = 'refused' | 'rate-limited' | 'server' | 'rejected' | 'not-found' | 'offline' | 'unreachable' | 'timeout';

export class IdcProxyError extends Error {
  constructor(
    readonly kind: ProxyFailureKind,
    message: string,
    readonly status?: number
  ) {
    super(message);
    this.name = 'IdcProxyError';
  }
}

export function isIdcProxyError(e: unknown): e is IdcProxyError {
  return e instanceof IdcProxyError;
}

const HOST = 'proxy.imaging.datacommons.cancer.gov';

/**
 * The failure for an HTTP status, a network error ('network': offline when
 * the browser says so, else unreachable) or no answer in time ('timeout').
 */
export function proxyFailure(
  status: number | 'network' | 'timeout',
  opts: { online?: boolean; seconds?: number } = {}
): IdcProxyError {
  if (status === 'timeout') {
    const within = opts.seconds ? ` within ${opts.seconds} s` : '';
    return new IdcProxyError('timeout', `The IDC image proxy did not answer${within}. It may be overloaded; try again in a few minutes.`);
  }
  if (status === 'network' || status === 0) {
    if (opts.online === false) {
      return new IdcProxyError('offline', 'This computer is offline. Reconnect to the network and open the series again.');
    }
    return new IdcProxyError(
      'unreachable',
      `The IDC image proxy (${HOST}) could not be reached. Check the network connection, VPN or firewall, then try again.`
    );
  }
  if (status === 403) {
    return new IdcProxyError(
      'refused',
      'The IDC image proxy refused the request (HTTP 403): its daily quota for this network is probably used up, or the series is not public. Try again tomorrow or from another network.',
      status
    );
  }
  if (status === 429) {
    return new IdcProxyError(
      'rate-limited',
      'The IDC image proxy is limiting requests from this network (HTTP 429). Wait a few minutes and try again.',
      status
    );
  }
  if (status === 204 || status === 404) {
    return new IdcProxyError('not-found', 'The IDC image proxy does not have this series. It may have been removed from IDC.', status);
  }
  if (status >= 500) {
    return new IdcProxyError('server', `The IDC image proxy failed with a server error (HTTP ${status}). Try again in a few minutes.`, status);
  }
  return new IdcProxyError('rejected', `The IDC image proxy rejected the request (HTTP ${status}).`, status);
}
