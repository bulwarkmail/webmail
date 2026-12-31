import type { Email, Mailbox } from '@/lib/jmap/types';
import type { FilterRule } from '@/lib/jmap/sieve-types';
import { generateUUID } from '@/lib/uuid';
import { buildSettingsPath } from '@/lib/deep-links';
import { keywordPointer, pointerToken } from '@/lib/jmap/patch-pointer';
import { toast } from '@/stores/toast-store';
import type { ToastAction } from '@/components/ui/toast';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { resolveEmailBlobContext } from '@/stores/email/routing';
import { type BatchActionTarget } from '@/stores/email/types';
import { actionKeyFor } from '@/lib/mail-origin';
import { useFilterStore } from '@/stores/filter-store';
import { useManagedAccountStore } from '@/stores/managed-account-store';
import { emailHooks } from '@/lib/plugin-hooks';
import { createMailboxWithHooks } from '@/lib/plugin-mail-hooks';
import { useQuickRuleStore, type NewFolderRequest, type QuickRuleEditor } from '@/stores/quick-rule-store';
import {
  FiltersChangedError,
  OpaqueFiltersError,
  readAccountFilters,
  restoreAccountFilters,
  updateAccountFilters,
  UnsureFiltersError,
  FiltersSaveVetoedError,
  type FiltersChange,
} from './account-filters';
import {
  addSendersToRule,
  applyQuickRule,
  buildPresetRule,
  insertRuleAtTop,
  isBulwarkRule,
  replaceOrInsertRule,
  takesSenders,
  type QuickRuleOutcome,
  type QuickRulePreset,
  type QuickRuleSubject,
  type RuleSender,
  type Translate,
} from './quick-rules';
import {
  planRetroactive,
  retroactiveSupport,
  retroProperties,
  retroQueryFilter,
  skipsSpam,
  toRetroMessage,
  type RetroPlan,
} from './retroactive';
import { knownSpamBypass, loadListIds, type QuickRuleTarget } from './quick-rule-target';
import { applyRuleToScope, planRuleForScope, trashedBy, type ApplyScope } from './rule-scope';
import { mainMailView } from '@/stores/email/store-handle';
import { refreshFilterStore } from './refresh-filter-store';

/** Translators for the namespaces the flow speaks in. */
export interface QuickRuleText {
  /** `notifications` */
  notifications: Translate;
  /** `settings.filters` */
  filters: Translate;
  /** `context_menu` */
  menu: Translate;
}

const EMPTY_PLAN: RetroPlan = { ids: [], steps: [] };
/** How long a fetched "can this script be written" answer is trusted. */
const STATUS_TTL_MS = 60_000;
const SAVED_TOAST_MS = 12_000;

/** Whether the filter store holds this account's script right now. */
export function filterStoreHolds(target: QuickRuleTarget): boolean {
  const filters = useFilterStore.getState();
  return useAuthStore.getState().client === target.client
    && filters.selectedAccountId === target.sieveAccountId
    && filters.isSupported
    && !filters.isLoading
    && !filters.error;
}

/**
 * Find out whether the account's script can take a rule (it is not a
 * hand-edited one). The filter store answers for the account it holds;
 * other accounts are read once and remembered for a minute. The save itself
 * reads the script again, so a stale answer never leads to a bad write.
 */
export function ensureFiltersStatus(target: QuickRuleTarget): void {
  const quick = useQuickRuleStore.getState();
  if (filterStoreHolds(target)) return;
  const cached = quick.statuses[target.key];
  if (cached && (cached.status === 'loading' || Date.now() - cached.at < STATUS_TTL_MS)) return;
  quick.setStatus(target.key, 'loading');
  readAccountFilters(target.client, target.sieveAccountId)
    .then(f => useQuickRuleStore.getState().setStatus(target.key, f.unsure ? 'unsure' : f.parsed.isOpaque ? 'opaque' : 'ready'))
    .catch(() => useQuickRuleStore.getState().setStatus(target.key, 'error'));
}

function reportWriteError(error: unknown, target: QuickRuleTarget, text: QuickRuleText): void {
  // The plugin that stopped the save is expected to have told the user.
  if (error instanceof FiltersSaveVetoedError) return;
  if (error instanceof OpaqueFiltersError) {
    useQuickRuleStore.getState().setStatus(target.key, 'opaque');
    toast.error(text.menu('rules.opaque_hint'));
    return;
  }
  if (error instanceof UnsureFiltersError) {
    toast.error(text.filters('scripts_off'), text.filters('scripts_off_where'));
    return;
  }
  toast.error(text.notifications('filters_save_failed'), error instanceof Error ? error.message : undefined);
}

/** What the rule would do to the mail already in `sourceMailboxId`. */
export async function planOnServer(
  target: QuickRuleTarget,
  rule: FilterRule,
  sourceMailboxId: string | null,
): Promise<RetroPlan> {
  if (!sourceMailboxId || !retroactiveSupport(rule).ok) return EMPTY_PLAN;
  const mailbox = target.mailboxes.find(m => m.id === sourceMailboxId);
  if (mailbox?.role === 'junk' && skipsSpam(rule)) return EMPTY_PLAN;
  const records = await target.client.queryEmailFields(
    retroQueryFilter(rule, mailbox?.originalId || sourceMailboxId),
    retroProperties(rule),
    target.accountId,
  );
  return planRetroactive(rule, records.map(toRetroMessage));
}

async function planSafely(target: QuickRuleTarget, rule: FilterRule, sourceMailboxId: string | null): Promise<RetroPlan> {
  try {
    return await planOnServer(target, rule, sourceMailboxId);
  } catch {
    return EMPTY_PLAN;
  }
}

/**
 * Carry out the plan's steps in order, through the store's batch actions, so
 * the list and its counters update as for a manual move. Returns false when a plugin stopped a
 * step (it tells the user why); the steps after it don't run.
 */
export async function executePlan(target: QuickRuleTarget, plan: RetroPlan): Promise<boolean> {
  const store = () => useEmailStore.getState();
  const viewClient = useAuthStore.getState().client ?? target.client;
  const batch = (ids: string[]): BatchActionTarget => ({ emailIds: ids, client: target.client, accountId: target.accountId });
  // The batch actions report a failure in `error` rather than throwing. One
  // that a plugin stopped leaves it alone, so an older error (the list's, say)
  // steps aside for the action and comes back.
  const run = async (action: () => Promise<boolean>): Promise<boolean> => {
    const older = store().error;
    if (older) useEmailStore.setState({ error: null });
    const done = await action();
    const error = store().error;
    if (error) throw new Error(error);
    if (!done && older) useEmailStore.setState({ error: older });
    return done;
  };
  for (const step of plan.steps) {
    switch (step.kind) {
      case 'mark_read':
        if (!(await run(() => store().batchMarkAsRead(viewClient, true, batch(step.ids))))) return false;
        break;
      case 'keyword': {
        // A direct server write, so it asks plugins itself like the store's
        // keyword actions do.
        const change = { emailIds: step.ids, added: [step.keyword], removed: [] };
        if (emailHooks.onBeforeEmailKeywordChange.size > 0
          && !(await emailHooks.onBeforeEmailKeywordChange.intercept(change))) {
          return false;
        }
        await target.client.batchUpdateKeywords(step.ids, { [keywordPointer(step.keyword)]: true }, target.accountId);
        // The rows of the rule's account in the list on screen, each by its
        // own key: a row of another account or login with one of the ids is
        // another message and keeps its keywords.
        const ids = new Set(step.ids);
        for (const row of store().emails) {
          if (!ids.has(row.id)) continue;
          const where = resolveEmailBlobContext(mainMailView(), row, viewClient);
          if (where.client !== target.client || (where.accountId ?? target.client.getAccountId()) !== target.accountId) continue;
          store().setEmailKeywordsLocal(row.id, { ...row.keywords, [step.keyword]: true }, actionKeyFor(row));
        }
        void emailHooks.onEmailKeywordChange.emit(change);
        break;
      }
      case 'copy':
        await target.client.batchUpdateKeywords(
          step.ids, { [`mailboxIds/${pointerToken(step.mailboxId)}`]: true }, target.accountId,
        );
        break;
      case 'move':
        if (!(await run(() => store().batchMoveToMailbox(viewClient, step.mailboxId, batch(step.ids))))) return false;
        break;
    }
  }
  return true;
}

/**
 * Run `rule` over the mail already in the folder; returns how many messages
 * changed, or null when a plugin stopped it.
 */
export async function applyRuleToExisting(
  target: QuickRuleTarget,
  rule: FilterRule,
  sourceMailboxId: string | null,
): Promise<number | null> {
  const plan = await planOnServer(target, rule, sourceMailboxId);
  if (!(await executePlan(target, plan))) return null;
  return plan.ids.length;
}

async function applyAndReport(
  target: QuickRuleTarget,
  rule: FilterRule,
  sourceMailboxId: string | null,
  text: QuickRuleText,
): Promise<void> {
  try {
    const count = await applyRuleToExisting(target, rule, sourceMailboxId);
    if (count !== null) toast.success(text.notifications('rule_applied', { count }));
  } catch (error) {
    toast.error(text.notifications('rule_apply_failed'), error instanceof Error ? error.message : undefined);
  }
}

/**
 * Run a saved rule over the mail already in a folder, from the folder's
 * context menu, the way "Apply to" in the rule dialog does (rule-scope.ts).
 * A progress toast stays up while the server is asked which messages match
 * and the changes are made; a rule that discards asks before it moves
 * anything to Trash.
 */
export async function runRuleOnFolder(
  target: QuickRuleTarget,
  rule: FilterRule,
  mailboxId: string,
  folderName: string,
  text: QuickRuleText,
): Promise<void> {
  const running = text.menu('rules.running', { name: rule.name, folder: folderName });
  let progressId = toast.progress(running, { progress: null });
  try {
    const plan = await planRuleForScope(target, rule, 'folder', mailboxId);
    const trashed = trashedBy(plan, target.mailboxes);
    if (trashed > 0) {
      toast.dismiss(progressId);
      if (!(await useQuickRuleStore.getState().askTrash(trashed))) return;
      progressId = toast.progress(running, { progress: null });
    }
    const done = await executePlan(target, plan);
    toast.dismiss(progressId);
    if (done) toast.success(text.notifications('rule_applied', { count: plan.ids.length }), { message: rule.name });
  } catch (error) {
    toast.dismiss(progressId);
    toast.error(text.notifications('rule_apply_failed'), error instanceof Error ? error.message : undefined);
  }
}

/**
 * Open an existing editable rule with the selected sender(s) already added.
 * The rule is re-read from the server at selection time; nothing is saved
 * until the user confirms in the normal rule editor.
 */
export async function openRuleWithSenders(
  target: QuickRuleTarget,
  ruleId: string,
  senders: RuleSender[],
  sourceMailboxId: string | null,
  text: QuickRuleText,
  options?: { includeSpam?: boolean },
): Promise<void> {
  let filters: Awaited<ReturnType<typeof readAccountFilters>>;
  try {
    filters = await readAccountFilters(target.client, target.sieveAccountId);
  } catch (error) {
    toast.error(text.menu('rules.load_failed'), error instanceof Error ? error.message : undefined);
    return;
  }
  if (filters.unsure || filters.parsed.isOpaque) {
    reportWriteError(filters.unsure ? new UnsureFiltersError() : new OpaqueFiltersError(), target, text);
    return;
  }
  const current = filters.parsed.rules.find(rule => rule.id === ruleId);
  if (!current || !isBulwarkRule(current)) {
    toast.error(text.menu('rules.load_failed'));
    return;
  }
  // Changed since the menu listed it.
  if (!takesSenders(current)) {
    toast.info(text.menu('rules.no_rule_fits'));
    return;
  }
  const result = addSendersToRule(current, senders);
  if (result.added.length === 0) {
    toast.info(text.menu('rules.sender_already_present'));
    return;
  }
  const rule = options?.includeSpam && !result.rule.includeSpam
    ? { ...result.rule, includeSpam: true }
    : result.rule;
  useQuickRuleStore.getState().openEditor({
    mode: 'edit',
    target,
    rule,
    suggestions: [],
    sourceMailboxId,
  });
}

/**
 * Open the rule editor on `ruleId` as the server has it now (the toast's copy
 * may be stale); `fallback` when it cannot be read.
 */
export async function openRuleEditor(
  target: QuickRuleTarget,
  ruleId: string,
  fallback: FilterRule,
  sourceMailboxId: string | null,
  text: QuickRuleText,
): Promise<void> {
  let rule = fallback;
  try {
    const filters = await readAccountFilters(target.client, target.sieveAccountId);
    if (filters.unsure || filters.parsed.isOpaque) {
      reportWriteError(filters.unsure ? new UnsureFiltersError() : new OpaqueFiltersError(), target, text);
      return;
    }
    rule = filters.parsed.rules.find(r => r.id === ruleId) ?? fallback;
  } catch {
    // Edit the copy we have; the save reads the script again anyway.
  }
  useQuickRuleStore.getState().openEditor({ mode: 'edit', target, rule, suggestions: [], sourceMailboxId });
}

function editAction(target: QuickRuleTarget, rule: FilterRule, sourceMailboxId: string | null, text: QuickRuleText): ToastAction {
  return {
    label: text.notifications('rule_edit'),
    onClick: () => { void openRuleEditor(target, rule.id, rule, sourceMailboxId, text); },
  };
}

async function undoChange(target: QuickRuleTarget, change: FiltersChange, text: QuickRuleText): Promise<void> {
  try {
    await restoreAccountFilters(target.client, change);
    refreshFilterStore(target.client, target.sieveAccountId);
    toast.success(text.notifications('rule_undone'));
  } catch (error) {
    toast.error(error instanceof FiltersChangedError
      ? text.notifications('rule_undo_conflict')
      : text.notifications('rule_undo_failed'));
  }
}

function undoAction(target: QuickRuleTarget, change: FiltersChange, text: QuickRuleText): ToastAction {
  return { label: text.notifications('rule_undo'), onClick: () => { void undoChange(target, change, text); } };
}

/**
 * Save a one-click rule right away, merged into an existing rule that does
 * the same thing where there is one, and offer to apply it to the mail
 * already in the folder, to edit it, or to undo it.
 */
export async function runPresetRule(params: {
  target: QuickRuleTarget;
  preset: QuickRulePreset;
  subject: QuickRuleSubject;
  sourceMailboxId: string | null;
  text: QuickRuleText;
  /** Source messages, used to check X-Spam-Status if menu header fetch is still in flight (#2076). */
  sourceEmails?: Email[];
}): Promise<void> {
  const { target, preset, sourceMailboxId, text, sourceEmails } = params;
  let subject = params.subject;
  const isMovePreset = preset.kind === 'move_sender' || preset.kind === 'move_domain' || preset.kind === 'move_list';
  if (isMovePreset && !subject.includeSpam && sourceEmails && sourceEmails.length > 0) {
    if (sourceEmails.some(e => knownSpamBypass(target, e) === undefined)) {
      await loadListIds(target, sourceEmails).catch(() => {});
    }
    if (sourceEmails.some(e => knownSpamBypass(target, e) === true)) {
      subject = { ...subject, includeSpam: true };
    }
  }
  const candidate = buildPresetRule(preset, subject, text.filters, generateUUID());
  const result: { outcome?: QuickRuleOutcome } = {};
  let change: FiltersChange | null;
  try {
    change = await updateAccountFilters(target.client, target.sieveAccountId, (rules) => {
      result.outcome = applyQuickRule(rules, candidate);
      return result.outcome.kind === 'covered' ? null : result.outcome.rules;
    });
  } catch (error) {
    reportWriteError(error, target, text);
    return;
  }
  useQuickRuleStore.getState().setStatus(target.key, 'ready');
  const outcome = result.outcome!;

  if (outcome.kind === 'covered' || !change) {
    toast.info(text.notifications('rule_already_covered', { name: outcome.rule.name }), {
      action: editAction(target, outcome.rule, sourceMailboxId, text),
    });
    return;
  }

  refreshFilterStore(target.client, target.sieveAccountId);
  const plan = await planSafely(target, outcome.added, sourceMailboxId);
  const added = outcome.added;
  toast.success(
    outcome.kind === 'merged'
      ? text.notifications('rule_merged', { name: outcome.rule.name })
      : text.notifications('rule_created'),
    {
      message: outcome.kind === 'created' ? outcome.rule.name : undefined,
      duration: SAVED_TOAST_MS,
      action: undoAction(target, change, text),
      secondaryAction: editAction(target, outcome.rule, sourceMailboxId, text),
      tertiaryAction: plan.ids.length > 0
        ? {
            label: text.notifications('rule_apply_existing', { count: plan.ids.length }),
            onClick: () => { void applyAndReport(target, added, sourceMailboxId, text); },
          }
        : undefined,
    },
  );
}

/**
 * Save the rule editor. "Create rule…" puts the rule at the top of the
 * account's rules as the user built it (no merging); an edit replaces the
 * rule in place.
 */
export async function saveEditorRule(
  editor: QuickRuleEditor,
  rule: FilterRule,
  applyToExisting: boolean | ApplyScope,
  text: QuickRuleText,
): Promise<void> {
  const { target, sourceMailboxId } = editor;
  let change: FiltersChange | null;
  try {
    change = await updateAccountFilters(target.client, target.sieveAccountId, (rules) =>
      editor.mode === 'edit' ? replaceOrInsertRule(rules, rule) : insertRuleAtTop(rules, rule));
  } catch (error) {
    reportWriteError(error, target, text);
    return;
  }
  if (!change) return;
  useQuickRuleStore.getState().setStatus(target.key, 'ready');
  refreshFilterStore(target.client, target.sieveAccountId);

  if (editor.mode === 'edit') {
    toast.success(text.notifications('filters_saved'));
    return;
  }

  let applied: number | null = null;
  if (applyToExisting && applyToExisting !== 'new') {
    try {
      applied = typeof applyToExisting === 'string'
        ? await applyRuleToScope(target, rule, applyToExisting, sourceMailboxId)
        : await applyRuleToExisting(target, rule, sourceMailboxId);
    } catch (error) {
      toast.error(text.notifications('rule_apply_failed'), error instanceof Error ? error.message : undefined);
    }
  }
  toast.success(text.notifications('rule_created'), {
    message: applied !== null ? text.notifications('rule_applied', { count: applied }) : rule.name,
    duration: SAVED_TOAST_MS,
    action: undoAction(target, change, text),
    secondaryAction: editAction(target, rule, sourceMailboxId, text),
  });
}

/** Create the folder the user named, then save the preset that files into it. */
export async function createFolderAndRunPreset(
  request: NewFolderRequest,
  name: string,
  text: QuickRuleText,
): Promise<void> {
  const made = await createPresetFolder(request, name, text);
  if (typeof made === 'string') toast.error(made);
  else if (made) await runPresetInFolder(request, made, text);
}

/** Makes the folder of a "Move to › New folder…" rule: why it couldn't be, or null where a plugin refused it and said so. */
export async function createPresetFolder(request: NewFolderRequest, name: string, text: QuickRuleText): Promise<Mailbox | string | null> {
  const { target } = request;
  try {
    return (await createMailboxWithHooks(target.client, name.trim(), undefined, target.shared ? target.accountId : undefined)) || null;
  } catch (error) {
    return [text.notifications('rule_folder_failed'), error instanceof Error ? error.message : ''].filter(Boolean).join(': ');
  }
}

export async function runPresetInFolder(request: NewFolderRequest, created: Mailbox, text: QuickRuleText): Promise<void> {
  const { target } = request;
  // The sidebar of the account on screen; other accounts follow their push.
  const email = useEmailStore.getState();
  if (useAuthStore.getState().client === target.client && !email.viewingAccountId) {
    void email.fetchMailboxes(target.client);
  }
  // A shared account's script names the folder by its server id.
  const mailbox = { id: created.originalId || created.id, path: created.name, name: created.name };
  await runPresetRule({
    target,
    preset: request.preset(mailbox),
    subject: request.subject,
    sourceMailboxId: request.sourceMailboxId,
    text,
  });
}

/** Settings › Filters for the account of the message; switches login first when it is another one. */
export async function openFilterSettings(target: QuickRuleTarget, navigate: (href: string) => void): Promise<void> {
  const auth = useAuthStore.getState();
  const login = target.clientAccountId;
  if (login && login !== auth.activeAccountId && auth.getClientForAccount(login) === target.client) {
    await auth.switchAccount(login);
  }
  // A shared or group account's rules are in its own script: Settings opens
  // scoped to it, as Manage does under Accounts.
  // Only in the login the account belongs to: the switch above can have failed.
  const shared = useAuthStore.getState().client === target.client && target.sieveAccountId !== target.client.getSieveAccountId()
    ? target.client.getSharedAccounts().find(a => a.id === target.sieveAccountId)
    : undefined;
  useManagedAccountStore.getState().setManagedAccount(shared ?? null);
  navigate(buildSettingsPath('filters'));
}
