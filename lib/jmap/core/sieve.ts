/**
 * Sieve scripts over JMAP (RFC 9661): listing, reading, writing, activating
 * and validating the scripts of an account. The primary Sieve account is
 * the default; a shared or group account's scripts live in that account.
 */
import { answerAt, methodErrorOf, requireResult, resultOf } from './calls';
import type { JmapCore } from './client';
import { SIEVE_CAPABILITY, usingCapabilities } from './protocol';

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

export function getSieveCapabilities(core: JmapCore, accountId?: string): SieveCapabilities | null {
  const accountInfo = core.getAccount(accountId || core.getSieveAccountId());
  if (!accountInfo?.accountCapabilities) return null;
  const caps = accountInfo.accountCapabilities[SIEVE_CAPABILITY];
  return (caps as SieveCapabilities) || null;
}

export async function getSieveScripts(core: JmapCore, accountId?: string): Promise<SieveScript[]> {
  const response = await core.request([
    ["SieveScript/get", {
      accountId: accountId || core.getSieveAccountId(),
      properties: SIEVE_SCRIPT_PROPERTIES,
    }, "0"]
  ], [...SIEVE_USING]);

  const sieveScriptResult = resultOf(answerAt(response), "SieveScript/get");
  if (sieveScriptResult) {
    return (sieveScriptResult.list || []) as SieveScript[];
  }
  throw new Error('Failed to fetch Sieve scripts');
}

export async function getSieveScriptContent(core: JmapCore, blobId: string, accountId?: string): Promise<string> {
  // Blobs are scoped per account, so a shared/group account's script must be
  // downloaded against that owner's accountId, not the primary one.
  const url = core.getBlobDownloadUrl(
    blobId, 'script.sieve', 'application/sieve', accountId || core.getSieveAccountId(),
  );
  const response = await core.authenticatedFetch(url, {});
  if (!response.ok) throw new Error(`Failed to download script: ${response.status}`);
  return response.text();
}

async function uploadSieveBlob(core: JmapCore, content: string, accountId?: string): Promise<string> {
  const uploadUrlTemplate = core.getUploadUrl();
  if (!uploadUrlTemplate) {
    throw new Error('Upload URL not available');
  }

  const targetAccountId = accountId || core.getSieveAccountId();
  const uploadUrl = uploadUrlTemplate.replace(
    '{accountId}',
    encodeURIComponent(targetAccountId)
  );

  const response = await core.authenticatedFetch(uploadUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/sieve',
    },
    body: content,
  });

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

export async function createSieveScript(core: JmapCore, name: string, content: string, activate?: boolean, accountId?: string): Promise<SieveScript> {
  const targetAccountId = accountId || core.getSieveAccountId();
  const blobId = await uploadSieveBlob(core, content, targetAccountId);

  const setArgs: Record<string, unknown> = {
    accountId: targetAccountId,
    create: {
      "new-script": { name, blobId }
    },
  };
  if (activate) {
    setArgs.onSuccessActivateScript = "#new-script";
  }

  const response = await core.request([
    ["SieveScript/set", setArgs, "0"]
  ], [...SIEVE_USING]);

  const result = resultOf(answerAt(response), "SieveScript/set");
  if (result) {
    if (result.notCreated?.["new-script"]) {
      const error = result.notCreated["new-script"];
      throw new Error(error.description || "Failed to create sieve script");
    }
    const createdId = result.created?.["new-script"]?.id;
    if (createdId) {
      const scripts = await getSieveScripts(core, targetAccountId);
      const script = scripts.find(s => s.id === createdId);
      if (script) return script;
    }
  }
  throw new Error("Failed to create sieve script");
}

export async function updateSieveScript(core: JmapCore, scriptId: string, content: string, activate?: boolean, accountId?: string): Promise<void> {
  const targetAccountId = accountId || core.getSieveAccountId();
  const blobId = await uploadSieveBlob(core, content, targetAccountId);

  const setArgs: Record<string, unknown> = {
    accountId: targetAccountId,
    update: {
      [scriptId]: { blobId }
    },
  };
  if (activate) {
    setArgs.onSuccessActivateScript = scriptId;
  }

  const response = await core.request([
    ["SieveScript/set", setArgs, "0"]
  ], [...SIEVE_USING]);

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

export async function deleteSieveScript(core: JmapCore, scriptId: string, accountId?: string): Promise<void> {
  const response = await core.request([
    ["SieveScript/set", {
      accountId: accountId || core.getSieveAccountId(),
      destroy: [scriptId]
    }, "0"]
  ], [...SIEVE_USING]);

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

export async function activateSieveScript(core: JmapCore, scriptId: string, accountId?: string): Promise<void> {
  await setActiveSieveScript(core, { onSuccessActivateScript: scriptId }, accountId, "Failed to activate sieve script");
}

export async function deactivateSieveScript(core: JmapCore, accountId?: string): Promise<void> {
  // RFC 9661 deactivates with onSuccessDeactivateScript. Stalwart (0.16 and
  // 1.0) answers onSuccessActivateScript: null without error but leaves the
  // script active, so a script could not be removed afterwards.
  await setActiveSieveScript(core, { onSuccessDeactivateScript: true }, accountId, "Failed to deactivate sieve script");
}

/** A SieveScript/set made only of the activation request argument `change`. */
async function setActiveSieveScript(core: JmapCore, change: Record<string, unknown>, accountId: string | undefined, failure: string): Promise<void> {
  const response = await core.request([
    ["SieveScript/set", {
      accountId: accountId || core.getSieveAccountId(),
      ...change,
    }, "0"]
  ], [...SIEVE_USING]);
  requireResult(response, "SieveScript/set", failure);
}

export async function validateSieveScript(core: JmapCore, content: string, accountId?: string): Promise<{ isValid: boolean; errors?: string[] }> {
  const targetAccountId = accountId || core.getSieveAccountId();
  const blobId = await uploadSieveBlob(core, content, targetAccountId);

  const response = await core.request([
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
