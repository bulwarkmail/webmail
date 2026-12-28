import type { StoreOwner } from '../../state';

/** A client signed in as `jmap`, as far as the owner of a store goes. `key`: what its server signs its web push with. */
export function signedInAs(jmap: string, server = 'https://mail.example.org', key?: string) {
  return {
    getAccountId: () => jmap,
    getServerUrl: () => server,
    getSessionSnapshot: (): unknown => (key ? { capabilities: { 'urn:ietf:params:jmap:webpush-vapid': { applicationServerKey: key } } } : null),
  };
}

export const ownerRecord = (jmap: string, server = 'https://mail.example.org', key?: string): StoreOwner => ({ jmap, server, ...(key ? { key } : {}) });
