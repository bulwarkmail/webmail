/**
 * Sieve scripts over JMAP (RFC 9661): listing, reading, writing, activating
 * and validating the scripts of an account. The primary Sieve account is
 * the default; a shared or group account's scripts live in that account.
 */
import { answerAt, expectResult, methodErrorOf, requireResult, resultOf, type GetResult } from './calls';
import type { JmapTransport } from './transport';
import { SIEVE_CAPABILITY, usingCapabilities, type JmapResponse } from './protocol';

export interface SieveScript {
  id: string;
  name: string;
  blobId: string;
  isActive: boolean;
}

export interface SieveCapabilities {
  implementation: string;
  maxSizeScript: number;
  sieveExtensions: string[];
  notificationMethods: string[];
  externalLists: string[];
  /** RFC 9661: redirects run per message; extra ones are skipped silently. */
  maxNumberRedirects?: number | null;
}

// The SieveScript properties (RFC 9661 §2), named so a server's default list
// can't leave one out.
const SIEVE_SCRIPT_PROPERTIES = ["id", "name", "blobId", "isActive"] as const;

const SIEVE_USING = usingCapabilities(SIEVE_CAPABILITY);
const SIEVE_CACHE_TTL_MS = 3_000;
const sieveScriptsCache = new WeakMap<JmapTransport, Map<string, { at: number; promise: Promise<SieveScript[]> }>>();

function invalidateSieveScriptsCache(t: JmapTransport, accountId: string): void {
  sieveScriptsCache.get(t)?.delete(accountId);
}

export function getSieveCapabilities(t: JmapTransport, accountId?: string): SieveCapabilities | null {
  const accountInfo = t.account(accountId || t.accountFor(SIEVE_CAPABILITY));
  if (!accountInfo?.accountCapabilities) return null;
  const caps = accountInfo.accountCapabilities[SIEVE_CAPABILITY];
  return (caps as SieveCapabilities) || null;
}

/** `fresh` asks the server also right after another read: for a read that a write goes by. */
export async function getSieveScripts(
  t: JmapTransport,
  accountId?: string,
  options?: { background?: boolean; fresh?: boolean },
): Promise<SieveScript[]> {
  const targetAccountId = accountId || t.accountFor(SIEVE_CAPABILITY);
  let byAccount = sieveScriptsCache.get(t);
  if (!byAccount) {
    byAccount = new Map();
    sieveScriptsCache.set(t, byAccount);
  }
  const hit = byAccount.get(targetAccountId);
  if (hit && !options?.fresh && Date.now() - hit.at < SIEVE_CACHE_TTL_MS) {
    return hit.promise;
  }
  const reqArgs: Parameters<JmapTransport['request']> = options?.background
    ? [[["SieveScript/get", { accountId: targetAccountId, properties: SIEVE_SCRIPT_PROPERTIES }, "0"]], [...SIEVE_USING], { background: true }]
    : [[["SieveScript/get", { accountId: targetAccountId, properties: SIEVE_SCRIPT_PROPERTIES }, "0"]], [...SIEVE_USING]];
  const entry = {
    at: Date.now(),
    promise: t.request(...reqArgs).then((response) => {
      const result = expectResult<GetResult<SieveScript>>(response, "SieveScript/get", { onError: 'throw', message: 'Failed to fetch Sieve scripts' });
      return result.list || [];
    }),
  };
  byAccount.set(targetAccountId, entry);
  const slot = byAccount;
  entry.promise.catch(() => {
    if (slot.get(targetAccountId) === entry) slot.delete(targetAccountId);
  });
  return entry.promise;
}

export async function getSieveScriptContent(
  t: JmapTransport,
  blobId: string,
  accountId?: string,
  options?: { background?: boolean },
): Promise<string> {
  // Blobs are scoped per account, so a shared/group account's script must be
  // downloaded against that owner's accountId, not the primary one.
  const targetAccountId = accountId || t.accountFor(SIEVE_CAPABILITY);
  const response = options?.background
    ? await t.download(targetAccountId, blobId, 'script.sieve', 'application/sieve', { background: true })
    : await t.download(targetAccountId, blobId, 'script.sieve', 'application/sieve');
  if (!response.ok) throw new Error(`Failed to download script: ${response.status}`);
  return response.text();
}

async function uploadSieveBlob(t: JmapTransport, content: string, accountId?: string): Promise<string> {
  const targetAccountId = accountId || t.accountFor(SIEVE_CAPABILITY);
  const response = await t.upload(targetAccountId, content, 'application/sieve');

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Failed to upload sieve script: ${response.status} - ${errorText.substring(0, 200)}`);
  }

  const result = await response.json();
  if (result.blobId) return result.blobId;
  const blobInfo = result[targetAccountId];
  if (blobInfo?.blobId) return blobInfo.blobId;
  throw new Error('Invalid upload response: blobId not found');
}

/** One SieveScript/set. A list read before or while it ran is not kept: it may be the old one. */
async function setSieveScripts(t: JmapTransport, accountId: string, args: Record<string, unknown>): Promise<JmapResponse> {
  try {
    return await t.request([["SieveScript/set", args, "0"]], [...SIEVE_USING]);
  } finally {
    invalidateSieveScriptsCache(t, accountId);
  }
}

export async function createSieveScript(t: JmapTransport, name: string, content: string, activate?: boolean, accountId?: string): Promise<SieveScript> {
  const targetAccountId = accountId || t.accountFor(SIEVE_CAPABILITY);
  const blobId = await uploadSieveBlob(t, content, targetAccountId);

  const setArgs: Record<string, unknown> = {
    accountId: targetAccountId,
    create: {
      "new-script": { name, blobId }
    },
  };
  if (activate) {
    setArgs.onSuccessActivateScript = "#new-script";
  }

  const response = await setSieveScripts(t, targetAccountId, setArgs);

  const result = resultOf(answerAt(response), "SieveScript/set");
  if (result) {
    if (result.notCreated?.["new-script"]) {
      const error = result.notCreated["new-script"];
      throw new Error(error.description || "Failed to create sieve script");
    }
    const createdId = result.created?.["new-script"]?.id;
    if (createdId) {
      const scripts = await getSieveScripts(t, targetAccountId);
      const script = scripts.find(s => s.id === createdId);
      if (script) return script;
    }
  }
  throw new Error("Failed to create sieve script");
}

export async function updateSieveScript(t: JmapTransport, scriptId: string, content: string, activate?: boolean, accountId?: string): Promise<void> {
  const targetAccountId = accountId || t.accountFor(SIEVE_CAPABILITY);
  const blobId = await uploadSieveBlob(t, content, targetAccountId);

  const setArgs: Record<string, unknown> = {
    accountId: targetAccountId,
    update: {
      [scriptId]: { blobId }
    },
  };
  if (activate) {
    setArgs.onSuccessActivateScript = scriptId;
  }

  const response = await setSieveScripts(t, targetAccountId, setArgs);

  const result = resultOf(answerAt(response), "SieveScript/set");
  if (result) {
    if (result.notUpdated?.[scriptId]) {
      const error = result.notUpdated[scriptId];
      throw new Error(error.description || "Failed to update sieve script");
    }
    return;
  }
  throw new Error("Failed to update sieve script");
}

export async function deleteSieveScript(t: JmapTransport, scriptId: string, accountId?: string): Promise<void> {
  const targetAccountId = accountId || t.accountFor(SIEVE_CAPABILITY);
  const response = await setSieveScripts(t, targetAccountId, { accountId: targetAccountId, destroy: [scriptId] });

  const result = resultOf(answerAt(response), "SieveScript/set");
  if (result) {
    if (result.notDestroyed?.[scriptId]) {
      const error = result.notDestroyed[scriptId];
      throw new Error(error.description || "Failed to delete sieve script");
    }
    return;
  }
  throw new Error("Failed to delete sieve script");
}

export async function activateSieveScript(t: JmapTransport, scriptId: string, accountId?: string): Promise<void> {
  await setActiveSieveScript(t, { onSuccessActivateScript: scriptId }, accountId, "Failed to activate sieve script");
}

export async function deactivateSieveScript(t: JmapTransport, accountId?: string): Promise<void> {
  // RFC 9661 deactivates with onSuccessDeactivateScript. Stalwart answers
  // onSuccessActivateScript: null without error but leaves the
  // script active, so a script could not be removed afterwards.
  await setActiveSieveScript(t, { onSuccessDeactivateScript: true }, accountId, "Failed to deactivate sieve script");
}

/** A SieveScript/set made only of the activation request argument `change`. */
async function setActiveSieveScript(t: JmapTransport, change: Record<string, unknown>, accountId: string | undefined, failure: string): Promise<void> {
  const targetAccountId = accountId || t.accountFor(SIEVE_CAPABILITY);
  const response = await setSieveScripts(t, targetAccountId, { accountId: targetAccountId, ...change });
  requireResult(response, "SieveScript/set", failure);
}

export async function validateSieveScript(t: JmapTransport, content: string, accountId?: string): Promise<{ isValid: boolean; errors?: string[] }> {
  const targetAccountId = accountId || t.accountFor(SIEVE_CAPABILITY);
  const blobId = await uploadSieveBlob(t, content, targetAccountId);

  const response = await t.request([
    ["SieveScript/validate", {
      accountId: targetAccountId,
      blobId,
    }, "0"]
  ], [...SIEVE_USING]);

  const result = resultOf(answerAt(response), "SieveScript/validate");
  if (result) {
    if (result.error) {
      return { isValid: false, errors: [result.error.description || "Validation failed"] };
    }
    return { isValid: true };
  }

  const error = methodErrorOf(answerAt(response));
  if (error) {
    return { isValid: false, errors: [error.description || "Validation failed"] };
  }

  return { isValid: false, errors: ['Unexpected validation response'] };
}
