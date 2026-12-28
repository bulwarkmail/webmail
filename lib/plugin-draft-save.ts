import type { IJMAPClient } from './jmap/client-interface';
import { emailHooks } from './plugin-hooks';
import { DEFAULT_TIMEOUT_MS } from './plugin-hook-bus';
import { mayRegisterHook } from './plugin-sandbox/permissions';
import { getSendGuardSource, guardState, rememberedHooks } from './plugin-send-guards';
import type { AlmostSavedDraft } from './plugin-types';

export class DraftPreparationError extends Error {
  constructor() { super('A plugin could not prepare the draft'); }
}

// A declaration belongs to one bundle. It also counts while its frame starts
// again, or while the plugin waits for a decision after repeated errors.
function missingHandler(running = emailHooks.onPrepareDraftSave?.pluginIds() ?? []): boolean {
  const state = getSendGuardSource()?.snapshot();
  if (!state || state.pluginsOff) return false;
  return state.plugins.some(plugin =>
    (plugin.enabled || plugin.holdsSends || plugin.error === 'auto-disabled' || state.forced(plugin))
    && (plugin.status === 'running' || guardState(plugin) !== null)
    && mayRegisterHook(plugin, 'onPrepareDraftSave')
    && !running.includes(plugin.id)
    && rememberedHooks(plugin)?.includes('onPrepareDraftSave'));
}

export function hasDraftHooks(): boolean {
  return !!(emailHooks.onBeforeDraftAutoSave?.size || emailHooks.onPrepareDraftSave?.size || missingHandler());
}

function completeDraft(value: unknown): value is AlmostSavedDraft {
  const draft = value as Partial<AlmostSavedDraft> | null;
  return Array.isArray(draft?.to) && typeof draft.subject === 'string' && typeof draft.body === 'string';
}

export type PreparedDraft = AlmostSavedDraft & { accountId?: string };

// Plugin uploads belong to the login's primary account. The composer takes
// care of its own attachments, including parts forwarded from other accounts.
async function copyUploadedParts(client: IJMAPClient, before: AlmostSavedDraft, saved: PreparedDraft) {
  const { accountId, attachments } = saved;
  if (!accountId || !attachments?.length) return;
  const primary = client.getAccountId();
  if (accountId === primary) return;
  const existing = new Set(before.attachments?.map(part => part.blobId));
  const uploads = [...new Set(attachments.map(part => part.blobId).filter(id => !existing.has(id)))];
  if (!uploads.length) return;
  const copied = await client.copyBlobs(primary, uploads, accountId);
  saved.attachments = attachments.map(part => existing.has(part.blobId)
    ? part : { ...part, blobId: copied[part.blobId] });
}

/** Only an optional handler can skip a typing save (null). Every other save needs a draft. */
export async function prepareDraftSave(
  client: IJMAPClient, original: AlmostSavedDraft, composerId?: string | null, auto = false,
): Promise<PreparedDraft | null> {
  const required = emailHooks.onPrepareDraftSave?.pluginIds() ?? [];
  const withId = (draft: AlmostSavedDraft) => composerId ? { ...draft, composerId } : draft;
  let draft = withId(original);
  if (emailHooks.onBeforeDraftAutoSave?.size) {
    const optional = await emailHooks.onBeforeDraftAutoSave.interceptWithValue(
      draft,
      result => result && typeof result === 'object' ? withId(result as AlmostSavedDraft) : undefined,
      { timeoutMs: DEFAULT_TIMEOUT_MS, skipPluginIds: required },
    );
    if (!optional.allowed && auto) return null;
    if (optional.allowed) draft = optional.value;
  }
  const active = emailHooks.onPrepareDraftSave?.pluginIds() ?? [];
  if (missingHandler(active) || required.some(id => !active.includes(id))) {
    throw new DraftPreparationError();
  }
  const before = draft;
  if (active.length) {
    const prepared = await emailHooks.onPrepareDraftSave.interceptWithValue(
      draft, result => completeDraft(result) ? withId(result) : undefined, { timeoutMs: DEFAULT_TIMEOUT_MS },
    );
    if (!prepared.allowed) throw new DraftPreparationError();
    draft = prepared.value;
  }
  if (!completeDraft(draft)) throw new DraftPreparationError();
  const { composerId: _id, ...saved } = draft as AlmostSavedDraft & { composerId?: string };
  const prepared = { ...saved, accountId: await client.resolveSendAccountId?.(saved.fromEmail) };
  if (active.length) await copyUploadedParts(client, before, prepared);
  return prepared;
}
