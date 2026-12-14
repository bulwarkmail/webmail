import { ACCOUNT_ID, nextState, type MethodArgs, type MethodHandler, type MethodResult } from './protocol';

// ---------------------------------------------------------------------------
// Identities
// ---------------------------------------------------------------------------

type MockIdentity = {
  id: string;
  name: string;
  email: string;
  replyTo: Array<{ name?: string; email: string }> | null;
  bcc: Array<{ name?: string; email: string }> | null;
  textSignature: string | null;
  htmlSignature: string | null;
  mayDelete: boolean;
};

const IDENTITIES: MockIdentity[] = [
  {
    id: 'identity-001',
    name: 'Dev User',
    email: 'dev@localhost',
    replyTo: null,
    bcc: null,
    textSignature: 'Dev User\nBulwark Webmail Developer',
    htmlSignature: '<p>Dev User<br><em>Bulwark Webmail Developer</em></p>',
    mayDelete: false,
  },
];

function handleIdentityGet(_args: MethodArgs, callId: string): MethodResult {
  return ['Identity/get', { accountId: ACCOUNT_ID, state: nextState(), list: IDENTITIES, notFound: [] }, callId];
}

function handleIdentitySet(args: MethodArgs, callId: string): MethodResult {
  const created: Record<string, { id: string }> = {};
  const updated: Record<string, null> = {};
  const destroyed: string[] = [];

  const create = args.create as Record<string, Record<string, unknown>> | undefined;
  if (create) {
    for (const [key, data] of Object.entries(create)) {
      const newId = `identity-${Date.now()}-${key}`;
      IDENTITIES.push({
        id: newId,
        name: (data.name as string) || '',
        email: (data.email as string) || '',
        replyTo: (data.replyTo as MockIdentity['replyTo']) ?? null,
        bcc: (data.bcc as MockIdentity['bcc']) ?? null,
        textSignature: (data.textSignature as string | null) ?? null,
        htmlSignature: (data.htmlSignature as string | null) ?? null,
        mayDelete: true,
      });
      created[key] = { id: newId };
    }
  }

  const update = args.update as Record<string, Record<string, unknown>> | undefined;
  if (update) {
    for (const [id, changes] of Object.entries(update)) {
      const identity = IDENTITIES.find((i) => i.id === id);
      if (identity) {
        // Email is immutable per the identity form, so it's never in `changes`.
        if (changes.name !== undefined) identity.name = changes.name as string;
        if (changes.replyTo !== undefined) identity.replyTo = changes.replyTo as MockIdentity['replyTo'];
        if (changes.bcc !== undefined) identity.bcc = changes.bcc as MockIdentity['bcc'];
        if (changes.textSignature !== undefined) identity.textSignature = changes.textSignature as string | null;
        if (changes.htmlSignature !== undefined) identity.htmlSignature = changes.htmlSignature as string | null;
        updated[id] = null;
      }
    }
  }

  const destroy = args.destroy as string[] | undefined;
  if (destroy) {
    for (const id of destroy) {
      const idx = IDENTITIES.findIndex((i) => i.id === id);
      if (idx !== -1) {
        IDENTITIES.splice(idx, 1);
        destroyed.push(id);
      }
    }
  }

  return ['Identity/set', { accountId: ACCOUNT_ID, oldState: nextState(), newState: nextState(), created, updated, destroyed, notCreated: null, notUpdated: null, notDestroyed: null }, callId];
}

export const identityMethods: Record<string, MethodHandler> = {
  'Identity/get': handleIdentityGet,
  'Identity/set': handleIdentitySet,
};