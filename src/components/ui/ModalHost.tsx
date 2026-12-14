import { useEffect, type ReactNode } from 'react';

/**
 * Puts the portal's host element in <body> while the layer is open. Its
 * effect runs before the layer's own, so the layer can focus its content.
 */
export function ModalHost({ host, children }: { host: HTMLElement; children: ReactNode }) {
  useEffect(() => {
    document.body.appendChild(host);
    return () => host.remove();
  }, [host]);
  return <>{children}</>;
}
