"use client";

import { MoveButtons } from "@/components/ui/move-buttons";
import { useListReorder } from "@/hooks/use-list-reorder";
import { useState, useEffect, useCallback, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { SettingsSection, ToggleSwitch, useAdvancedVisibility } from "./settings-section";
import { SettingsLinkRow, goToSettings } from "./settings-link-row";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { TermInfo } from "@/components/ui/term";
import { useAskForAccount } from "@/components/ui/use-ask-for-account";
import { useKeywordFormat } from "@/hooks/use-keyword-format";
import { usePeriodStatus } from "@/hooks/use-period-status";
import { RuleEditor, isAutomaticRuleName } from "@/components/filters/rule-editor";
import { previewRule } from "@/lib/filters/rule-preview";
import { SieveEditorModal } from "@/components/filters/sieve-editor-modal";
import { filtersReady, readFiltersIfChanged, useFilterStore, watchFilterReads, watchFilters } from "@/stores/filter-store";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { useSettingsStore } from "@/stores/settings-store";
import { toast } from "@/stores/toast-store";
import type { FilterAction, FilterCondition, FilterRule } from "@/lib/jmap/sieve-types";
import type { Mailbox } from "@/lib/jmap/types";
import { forwardsAround, inRunOrder, worstCaseForwards } from "@/lib/filters/forward-limit";
import { isPeriodBoundary, periodStatus, supportsPeriods } from "@/lib/sieve/period";
import { supportsRegex } from "@/lib/sieve/regex";
import { isManagedScriptName, stripRuleForMetadata } from "@/lib/sieve/generator";
import { parseScript } from "@/lib/sieve/parser";
import { cn } from "@/lib/cn";
import { formatDateTime } from "@/lib/date-format";
import { useVacationStore } from "@/stores/vacation-store";
import { useManagedAccountStore } from "@/stores/managed-account-store";
import { FiltersChangedError, FiltersNotLoadedError } from "@/lib/filters/account-filters";
import { runRuleOnScope, type ApplyScope } from "@/lib/filters/rule-scope";
import { resolveMailboxRuleTarget } from "@/lib/filters/quick-rule-target";
import { localizeMailboxName } from "@/lib/mailbox-label";
import { knownPlugins, knownPluginsComplete, subscribeKnownPlugins } from "@/lib/plugin-sandbox/known-plugins";
import { Plus, GripVertical, Loader2, ArrowRight } from "@/components/icons";
import { moveItem } from "@/lib/move-item";

function isReadonlyRule(r: FilterRule): boolean {
  return r.origin === "external" || r.origin === "opaque";
}

/** Whether both are the same rule with the same content. */
function isSameRule(a: FilterRule, b: FilterRule): boolean {
  return JSON.stringify(stripRuleForMetadata(a)) === JSON.stringify(stripRuleForMetadata(b));
}

/** The app a rule was made in (lib/sieve/parser.ts names the ones it knows), or null. */
function originApp(r: FilterRule): string | null {
  return r.originLabel && r.originLabel !== "External" ? r.originLabel : null;
}

/** How many values of one condition the sentence names before "and 2 more". */
const VALUES_SHOWN = 3;

/** Comparisons that read without their word: "From acme.com", not "From contains acme.com". */
const PLAIN_COMPARATORS = new Set(["contains", "is", "address_is", "domain_is"]);

/**
 * The rule's period ("5 Oct 2026, 08:00 – …") and, for a rule that is on,
 * where now falls in it; null without a period.
 */
function usePeriodLabel(rule: FilterRule): { range: string; status: string | null } | null {
  const t = useTranslations("settings.filters");
  const timeFormat = useSettingsStore((s) => s.timeFormat);
  const status = periodStatus(rule);
  if (!status) return null;
  const format = (boundary: string | undefined) => isPeriodBoundary(boundary)
    ? formatDateTime(boundary, timeFormat, { day: "numeric", month: "short", year: "numeric" })
    : "…";
  return {
    range: `${format(rule.activeFrom)} – ${format(rule.activeUntil)}`,
    // A rule that is off does nothing in any period; "active" next to it
    // would say otherwise.
    status: rule.enabled ? t(`period_status_${status}`) : null,
  };
}

/**
 * "Out of office is on", with the way to its settings, while the auto-reply
 * answers: not before its period, nor after it.
 */
function VacationActiveRow() {
  const t = useTranslations("settings.filters");
  const fromDate = useVacationStore((s) => s.fromDate);
  const toDate = useVacationStore((s) => s.toDate);
  const period = usePeriodStatus(fromDate, toDate);
  if (period === "scheduled" || period === "expired") return null;
  return (
    <SettingsLinkRow
      label={t("vacation_active")}
      description={t("vacation_active_description")}
      button={t("vacation_configure")}
      onClick={() => goToSettings("vacation")}
    />
  );
}

/**
 * A rule as one line a person can read: which mail, an arrow, what happens
 * to it ("From lufthansa.com or bahn.de → Move to folder Travel"). Values
 * go without quotes, the folder and tag in bold, a long list of values as
 * "and 2 more".
 */
export function RuleSummary({ rule, primary = false }: { rule: FilterRule; primary?: boolean }) {
  const t = useTranslations("settings.filters");
  const tEditor = useTranslations("settings.filters.editor");
  const { tagName } = useKeywordFormat();
  const period = usePeriodLabel(rule);

  const values = (value: string | string[]) => {
    const list = (Array.isArray(value) ? value : [value]).filter((v) => v !== "");
    if (list.length <= 1) return list[0] ?? "";
    if (list.length > VALUES_SHOWN) {
      return `${list.slice(0, VALUES_SHOWN).join(", ")} ${t("and_more", { count: list.length - VALUES_SHOWN })}`;
    }
    return `${list.slice(0, -1).join(", ")} ${t("or")} ${list[list.length - 1]}`;
  };

  const condition = (c: FilterCondition) => {
    if (c.field === "all") return t("condition_fields.all");
    if (c.field === "attachment") {
      return c.comparator === "has_any" ? tEditor("has_attachment") : `${tEditor("attachment_type")} ${values(c.value)}`;
    }
    const field = c.field === "header" ? (c.headerName || t("condition_fields.header")) : t(`condition_fields.${c.field}`);
    // A locale may leave a comparison without words of its own (Mongolian "starts with").
    const comparison = PLAIN_COMPARATORS.has(c.comparator) ? "" : t(`comparators.${c.comparator}`);
    return [field, comparison, values(c.value)].filter(Boolean).join(" ");
  };

  const action = (a: FilterAction): ReactNode => {
    const label = t(`action_types.${a.type}`);
    if ((a.type === "move" || a.type === "copy") && a.value) {
      return <>{label} <strong className="font-medium text-foreground">{a.value.split("/").pop()}</strong></>;
    }
    if (a.type === "add_label" && a.value) {
      return <>{label} <strong className="font-medium text-foreground">{tagName(a.value)}</strong></>;
    }
    if (a.type === "forward" && a.value) return `${label} ${a.value}`;
    return label;
  };

  const joiner = ` ${rule.matchType === "all" ? t("and") : t("or")} `;
  // Several forwards are one action with several addresses.
  const shownActions = rule.actions.filter((a, i) => a.type !== "forward" || rule.actions.findIndex((b) => b.type === "forward") === i);
  const forwards = rule.actions.filter((a) => a.type === "forward").map((a) => a.value ?? "");

  return (
    <p className={cn("text-sm break-words", primary ? "text-foreground" : "text-muted-foreground")} data-testid="rule-summary">
      {rule.conditions.map(condition).join(joiner)}
      {" "}<ArrowRight className="mx-0.5 inline w-3.5 h-3.5" aria-label={t("then")} />{" "}
      {shownActions.map((a, i) => (
        <span key={i}>
          {i > 0 && ", "}
          {a.type === "forward" ? `${t("action_types.forward")} ${values(forwards)}` : action(a)}
        </span>
      ))}
      {period && <span className="ms-1">({period.range}{period.status && `, ${period.status}`})</span>}
    </p>
  );
}

/** A script the editor can't show as a rule, read-only, with the way to the raw editor. */
function ScriptView({ title, note, script, onEdit, onClose }: {
  title: string;
  note?: string;
  script: string;
  onEdit?: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("settings.filters");
  const tCommon = useTranslations("common");
  return (
    <Dialog
      isOpen
      onClose={onClose}
      title={title}
      description={note}
      size="lg"
      testId="filter-script-view"
      footer={(
        <>
          {onEdit && <Button variant="outline" className="me-auto" onClick={onEdit}>{t("open_sieve_editor")}</Button>}
          <Button onClick={onClose}>{tCommon("close")}</Button>
        </>
      )}
    >
      <pre dir="ltr" className="text-xs font-mono whitespace-pre-wrap break-all text-foreground bg-muted rounded-md p-3 max-h-[50vh] overflow-y-auto">
        {script.trim()}
      </pre>
    </Dialog>
  );
}

export function FilterSettings() {
  const t = useTranslations("settings.filters");
  const tNotifications = useTranslations("notifications");
  const tConflict = useTranslations("offlineConflicts");
  const tSafety = useTranslations("plugin_safety");
  // The raw script editor is for people who asked for the advanced settings;
  // a search result shows it once. It follows the switch itself too, so it
  // stays hidden outside a settings page.
  const showAdvanced = useSettingsStore((s) => s.showAdvancedSettings);
  const rawEditor = useAdvancedVisibility(true);
  const showRawEditor = rawEditor.visible && (showAdvanced || rawEditor.revealed);
  const tSidebar = useTranslations("sidebar");
  const { client, activeAccountId } = useAuthStore();
  const storeMailboxes = useEmailStore((s) => s.mailboxes);
  const fetchMailboxes = useEmailStore((s) => s.fetchMailboxes);

  const {
    rules,
    isLoading,
    isSaving,
    error,
    isSupported,
    isOpaque,
    rawScript,
    vacationSettings,
    includeVacation,
    vacationScriptName,
    vacationForward,
    serverRules,
    pluginSections,
    removePluginSection,
    sieveCapabilities,
    selectAccount,
    saveFilters,
    addRule,
    updateRule,
    deleteRule,
    reorderRules,
    toggleRule,
    setRawScript,
    resetToVisualBuilder,
    validateScript,
  } = useFilterStore();

  // Scoped to a shared/group account when the settings panel is managing one.
  const managedAccountId = useManagedAccountStore((s) => s.managedAccountId);
  const isPrimaryAccount = !managedAccountId;

  // Folders offered as "move to" targets in the rule editor must belong to the
  // account whose filters we're editing. For a shared account, fetch that
  // account's mailboxes (the email store only holds the active account's). They
  // are this account's own folders within its Sieve context, so present them as
  // non-shared — otherwise the rule modal filters them out (it drops isShared
  // mailboxes, which are normally other accounts' folders merged into the view).
  const [scopedMailboxes, setScopedMailboxes] = useState<Mailbox[]>([]);
  useEffect(() => {
    if (!client || !managedAccountId) {
      setScopedMailboxes([]);
      return;
    }
    let cancelled = false;
    void client
      .getMailboxes(managedAccountId)
      .then((mbs) => {
        if (!cancelled) setScopedMailboxes(mbs.map((mb) => ({ ...mb, isShared: false })));
      })
      .catch(() => {
        if (!cancelled) setScopedMailboxes([]);
      });
    return () => { cancelled = true; };
  }, [client, managedAccountId]);

  // The "move to" folder list for the primary account comes from the email
  // store, which is normally populated when the mail view mounts. When the app
  // is opened or refreshed directly on Settings (the mail view never mounted),
  // that store is empty, leaving the rule editor's folder dropdown blank. Fetch
  // mailboxes on demand here so Filters never depends on having visited Inbox
  // first. fetchMailboxes guards against transient empty results and selecting
  // an inbox, so it's safe to call independently; a ref keeps it to one attempt
  // per client.
  const primaryFetchClientRef = useRef<typeof client | null>(null);
  useEffect(() => {
    if (managedAccountId || !client || storeMailboxes.length > 0) return;
    if (primaryFetchClientRef.current === client) return;
    primaryFetchClientRef.current = client;
    void fetchMailboxes(client);
  }, [client, managedAccountId, storeMailboxes.length, fetchMailboxes]);

  const mailboxes = managedAccountId ? scopedMailboxes : storeMailboxes;

  const vacationStoreEnabled = useVacationStore((s) => s.isEnabled);
  // Vacation uses a separate per-(primary)-account mechanism (RFC 9661), so the
  // "vacation active" banner only applies when editing the personal account.
  // An include of Stalwart 1.2's "managed" stays while the auto-reply is off
  // (stores/filter-store.ts), so only the server says whether that one is on.
  const includesAutoReply = includeVacation && !isManagedScriptName(vacationScriptName);
  const vacationEnabled =
    isPrimaryAccount && (vacationStoreEnabled || vacationSettings?.isEnabled || includesAutoReply);

  const [editingRule, setEditingRule] = useState<FilterRule | undefined>();
  const [showRuleModal, setShowRuleModal] = useState(false);
  const [showSieveEditor, setShowSieveEditor] = useState(false);
  // A rule or part of the script the editor can't show as a rule, read-only.
  const [scriptView, setScriptView] = useState<{ title: string; note?: string; script: string; editable: boolean } | null>(null);

  // A message can collect only so many forwards on this server. The rules run
  // in the order listed, behind the out of office forwarding, and one that
  // stops ends the script for its messages, so the order counts (see
  // lib/filters/forward-limit.ts).
  const redirectLimit = sieveCapabilities?.maxNumberRedirects;
  const runOrder = inRunOrder(rules, vacationForward);
  const tooManyForwards =
    typeof redirectLimit === "number" && redirectLimit > 0 && worstCaseForwards(runOrder) > redirectLimit;
  // A limit of 0: the server runs no redirect, so the rules' forwards do nothing.
  const forwardsIgnored = redirectLimit === 0 && worstCaseForwards(rules) > 0;
  // The edited rule where it is; a new one goes below Bulwark's own rules.
  const editedIndex = editingRule ? rules.findIndex((r) => r.id === editingRule.id) : -1;
  const forwardsOfEdited = forwardsAround(
    runOrder,
    runOrder.length - rules.length +
      (editedIndex >= 0 ? editedIndex : rules.filter((r) => !isReadonlyRule(r)).length),
    editedIndex >= 0,
  );

  useEffect(() => {
    if (client && isSupported) {
      // Always pass a concrete account id (managed shared account, or the
      // primary Sieve account) so switching never falls back to a stale
      // previously-selected account.
      void selectAccount(client, managedAccountId ?? client.getSieveAccountId());
    }
  }, [client, isSupported, managedAccountId, selectAccount]);

  const reportSaveFailed = useCallback(
    (error: unknown) => {
      const title = tNotifications("filters_save_failed");
      if (error instanceof FiltersNotLoadedError) toast.error(title, t(error.stillReading ? "loading" : "fetch_error"));
      else if (error instanceof FiltersChangedError) toast.error(title, tConflict("changed"));
      else toast.error(title);
    },
    [t, tConflict, tNotifications]
  );

  // Undo from a toast, also right after the save it undoes, while the filters
  // are read again. `putBack` goes by what is there then.
  const undoWith = useCallback(
    async (isOnScreen: () => boolean, putBack: () => (() => void) | null) => {
      if (!client) return;
      try {
        // Another account's filters are on screen: it can't go in there.
        const ready = isOnScreen() ? filtersReady(client) : null;
        if (ready) await ready;
        if (!isOnScreen()) {
          toast.error(tNotifications("filters_save_failed"));
          return;
        }
        if (useFilterStore.getState().isOpaque) {
          toast.error(tNotifications("filters_save_failed"), tNotifications("rule_undo_conflict"));
          return;
        }
        const takeOut = putBack();
        // It is there already.
        if (!takeOut) return;
        const stillThere = watchFilterReads();
        try {
          await saveFilters(client);
        } catch (error) {
          if (stillThere()) takeOut();
          throw error;
        }
      } catch (error) {
        reportSaveFailed(error);
      }
    },
    [client, saveFilters, reportSaveFailed, tNotifications]
  );

  const handleToggle = useCallback(
    async (ruleId: string) => {
      const stillThere = watchFilterReads();
      toggleRule(ruleId);
      if (client) {
        try {
          await saveFilters(client);
        } catch (error) {
          if (stillThere()) toggleRule(ruleId);
          reportSaveFailed(error);
        }
      }
    },
    [client, toggleRule, saveFilters, reportSaveFailed]
  );

  // A rule can be put back as it was, so it goes at once with an Undo (R3).
  const handleDelete = useCallback(
    async (ruleId: string) => {
      const isOnScreen = watchFilters();
      if (client) {
        try {
          const ready = filtersReady(client);
          if (ready) await ready;
        } catch (error) {
          reportSaveFailed(error);
          return;
        }
      }
      const before = useFilterStore.getState().rules;
      const deletedRule = before.find((r) => r.id === ruleId);
      if (!deletedRule) return;
      const above = before.slice(0, before.indexOf(deletedRule)).map((r) => r.id);
      const stillThere = watchFilterReads();
      deleteRule(ruleId);
      if (!client) return;
      // That rule alone, below the closest rule that was above it: the others may have changed since.
      const putBack = () => {
        const { rules: current } = useFilterStore.getState();
        if (current.some((r) => r.id === ruleId)) return null;
        const at = current.findLastIndex((r) => above.includes(r.id)) + 1;
        useFilterStore.setState({ rules: [...current.slice(0, at), deletedRule, ...current.slice(at)] });
        return () => useFilterStore.setState((s) => ({ rules: s.rules.filter((r) => r.id !== ruleId) }));
      };
      try {
        await saveFilters(client);
      } catch (error) {
        if (stillThere()) putBack();
        reportSaveFailed(error);
        return;
      }
      toast.success(tNotifications("filters_deleted"), {
        action: { label: tNotifications("rule_undo"), onClick: () => void undoWith(isOnScreen, putBack) },
      });
    },
    [client, deleteRule, saveFilters, reportSaveFailed, undoWith, tNotifications]
  );

  // Sections a plugin added to the script run on the user's mail like any
  // rule. Those of a plugin this browser doesn't have (removed, or never
  // installed here) have nobody to keep them up to date: each shows as one
  // row that can be removed. Only once the plugin list is complete, so an
  // admin's plugin that hasn't arrived yet never looks like a stray.
  const installedPlugins = useSyncExternalStore(
    subscribeKnownPlugins,
    () => (knownPluginsComplete() ? knownPlugins() : null),
    () => null,
  );
  const orphanSections = useMemo(
    () => (installedPlugins ? pluginSections.filter((section) => !installedPlugins.some((p) => p.id === section.id)) : []),
    [installedPlugins, pluginSections],
  );

  const handleRemoveSection = useCallback(
    async (id: string) => {
      const section = useFilterStore.getState().pluginSections.find((s) => s.id === id);
      if (!section || !client) return;
      const isOnScreen = watchFilters();
      const stillThere = watchFilterReads();
      removePluginSection(id);
      const putBack = () => {
        const current = useFilterStore.getState().pluginSections;
        if (current.some((s) => s.id === id)) return null;
        useFilterStore.setState({ pluginSections: [...current, section] });
        return () => removePluginSection(id);
      };
      try {
        await saveFilters(client);
      } catch (error) {
        if (stillThere()) putBack();
        reportSaveFailed(error);
        return;
      }
      toast.success(tSafety("section_removed", { id }), {
        action: { label: tNotifications("rule_undo"), onClick: () => void undoWith(isOnScreen, putBack) },
      });
    },
    [client, removePluginSection, saveFilters, reportSaveFailed, undoWith, tNotifications, tSafety]
  );

  // A rule only sees new mail. Its dialog offers to sort what is already in
  // the Inbox too, as Gmail's "Also apply filter to matching conversations"
  // does: for the user's own account, where the Inbox can be searched.
  const inboxOffer = useMemo(() => {
    if (!isPrimaryAccount || !client) return null;
    const inbox = storeMailboxes.find((m) => m.role === "inbox" && !m.isShared);
    const target = inbox ? resolveMailboxRuleTarget(useEmailStore.getState, inbox)?.target ?? null : null;
    if (!inbox || !target || target.client !== client) return null;
    const folder = localizeMailboxName(inbox.role, inbox.name, (k) => tSidebar(`mailboxes.${k}`));
    return { inbox, target, folder };
  }, [isPrimaryAccount, client, storeMailboxes, tSidebar]);

  // The script the open dialog started from, and the save it waits with: one
  // at a time, dropped when the dialog is closed before it went out.
  const dialogScript = useRef("");
  // Whether the filters on screen are still those of the account it opened for.
  const dialogOnScreen = useRef<() => boolean>(() => true);
  const dialogSave = useRef<object | null>(null);
  // The raw editor's save was refused: the script is this one by now.
  const [sieveConflict, setSieveConflict] = useState<{ script: string } | null>(null);
  const openSieveEditor = () => {
    dialogScript.current = rawScript;
    dialogSave.current = null;
    dialogOnScreen.current = watchFilters();
    setSieveConflict(null);
    setShowSieveEditor(true);
  };
  const closeSieveEditor = () => {
    dialogSave.current = null;
    setShowSieveEditor(false);
  };
  const openEditor = (rule?: FilterRule) => {
    dialogScript.current = rawScript;
    dialogSave.current = null;
    dialogOnScreen.current = watchFilters();
    setEditingRule(rule);
    setShowRuleModal(true);
  };
  const closeEditor = useCallback(() => {
    dialogSave.current = null;
    setShowRuleModal(false);
    setEditingRule(undefined);
  }, []);
  // What was typed for one account never goes into another one.
  useEffect(() => () => {
    closeEditor();
    setShowSieveEditor(false);
  }, [activeAccountId, managedAccountId, closeEditor]);

  /**
   * Makes the filters ready for a dialog's save, once a running read is done.
   * False when it can't go out: the dialog then stays open with what was typed.
   * `report` says why.
   */
  const readyForDialogSave = useCallback(
    async (fits: () => boolean, report: (error: unknown) => void = reportSaveFailed): Promise<boolean> => {
      if (!client) return true;
      if (dialogSave.current) return false;
      const save = {};
      dialogSave.current = save;
      const isOnScreen = dialogOnScreen.current;
      try {
        const ready = filtersReady(client);
        if (ready) await ready;
        if (isOnScreen()) await readFiltersIfChanged(client);
        // Closed while it waited: what was typed was given up.
        if (dialogSave.current !== save) return false;
        if (!isOnScreen()) throw new FiltersNotLoadedError();
        if (!fits()) throw new FiltersChangedError();
        return true;
      } catch (error) {
        if (dialogSave.current === save) {
          dialogSave.current = null;
          report(error);
        }
        return false;
      }
    },
    [client, reportSaveFailed]
  );

  const handleSaveRule = useCallback(
    async (rule: FilterRule, options?: { applyTo: ApplyScope }) => {
      // The rule goes in by its id, next to what changed since the dialog
      // opened, unless that very rule changed.
      const fits = () => {
        const { isOpaque: byHand, rawScript: now, rules: current } = useFilterStore.getState();
        if (byHand) return false;
        if (!editingRule || now === dialogScript.current) return true;
        const rule = current.find((r) => r.id === editingRule.id);
        // The dialog may have opened on a change that was still being saved:
        // the rule is then as it was shown, or as before when that save failed.
        const before = parseScript(dialogScript.current).rules.find((r) => r.id === editingRule.id);
        if (rule && (isSameRule(rule, editingRule) || (!!before && isSameRule(rule, before)))) return true;
        // The user is told; saving once more puts this rule in all the same.
        dialogScript.current = now;
        return false;
      };
      if (!(await readyForDialogSave(fits))) return;
      const { rules: previousRules } = useFilterStore.getState();
      const stillThere = watchFilterReads();
      // A rule whose first save failed while its dialog was open is not there to be changed.
      if (editingRule && previousRules.some((r) => r.id === rule.id)) {
        updateRule(rule.id, rule);
      } else {
        addRule(rule);
      }
      closeEditor();

      if (client) {
        try {
          await saveFilters(client);
        } catch (error) {
          if (stillThere()) useFilterStore.setState({ rules: previousRules });
          reportSaveFailed(error);
          return;
        }
        // The box in the dialog: run the saved rule over the Inbox now.
        if (options?.applyTo && options.applyTo !== "new" && inboxOffer) {
          void runRuleOnScope(inboxOffer.target, rule, options.applyTo, inboxOffer.inbox.id, {
            running: (name) => t("editor.applying", { name }),
            applied: (count) => tNotifications("rule_applied", { count }),
            failed: tNotifications("rule_apply_failed"),
          });
        }
      }
    },
    [editingRule, updateRule, addRule, client, closeEditor, readyForDialogSave, saveFilters, reportSaveFailed, tNotifications, inboxOffer, t]
  );

  const handleSaveSieve = useCallback(
    async (content: string) => {
      // The editor itself says so and offers the current script.
      const report = (error: unknown) => {
        if (error instanceof FiltersChangedError) setSieveConflict({ script: useFilterStore.getState().rawScript });
        else reportSaveFailed(error);
      };
      // It replaces the whole script: only the one it was typed over, or the
      // one shown in the editor since.
      if (!(await readyForDialogSave(() => useFilterStore.getState().rawScript === dialogScript.current, report))) return;
      const save = dialogSave.current;
      const stillThere = watchFilterReads();
      const { isOpaque: wasOpaque, rawScript: before, rules: rulesBefore } = useFilterStore.getState();
      setRawScript(content);
      useFilterStore.setState({ isOpaque: true, rules: [] });
      if (client) {
        try {
          await saveFilters(client);
          toast.success(tNotifications("filters_saved"));
          if (dialogSave.current === save) setShowSieveEditor(false);
        } catch (error) {
          // Nothing changed on the server. The editor keeps what was typed.
          if (stillThere()) useFilterStore.setState({ isOpaque: wasOpaque, rawScript: before, rules: rulesBefore });
          report(error);
        } finally {
          if (dialogSave.current === save) dialogSave.current = null;
        }
      }
    },
    [client, readyForDialogSave, setRawScript, saveFilters, reportSaveFailed, tNotifications]
  );

  const tDialog = useTranslations("confirm_dialog");
  const ask = useAskForAccount();
  const { confirm } = ask;
  // The script typed in the raw editor is thrown away, so it asks first (R3).
  const handleResetToVisual = useCallback(async () => {
    const isOnScreen = watchFilters();
    const { rawScript: asked } = useFilterStore.getState();
    const ok = await confirm({
      at: "reset",
      title: t("reset_title"),
      message: `${t("reset_warning")} ${tDialog("cannot_undo")}`,
      confirmText: t("confirm_reset"),
      variant: "destructive",
    });
    if (!ok || !isOnScreen()) return;
    const { isOpaque: wasOpaque, rawScript: before, rules: rulesBefore, externalRequires } = useFilterStore.getState();
    // Not the script the question was about.
    if (before !== asked) {
      reportSaveFailed(new FiltersChangedError());
      return;
    }
    const stillThere = watchFilterReads();
    resetToVisualBuilder();
    if (client) {
      try {
        await saveFilters(client);
        toast.success(tNotifications("filters_saved"));
      } catch (error) {
        if (stillThere()) useFilterStore.setState({ isOpaque: wasOpaque, rawScript: before, rules: rulesBefore, externalRequires });
        reportSaveFailed(error);
      }
    }
  }, [confirm, t, tDialog, resetToVisualBuilder, client, saveFilters, reportSaveFailed, tNotifications]);

  const handleValidate = useCallback(
    async (content: string) => {
      if (!client) return { isValid: false, errors: ["No client"] };
      return validateScript(client, content);
    },
    [client, validateScript]
  );

  // Dragging and the Move up / Move down buttons both end here.
  const moveRule = useCallback(
    async (fromIndex: number, dropIndex: number) => {
      const previousOrder = rules.map((r) => r.id);
      const stillThere = watchFilterReads();
      reorderRules(moveItem(previousOrder, fromIndex, dropIndex));

      if (client) {
        try {
          await saveFilters(client);
        } catch (error) {
          if (stillThere()) reorderRules(previousOrder);
          reportSaveFailed(error);
        }
      }
    },
    [rules, reorderRules, client, saveFilters, reportSaveFailed]
  );
  const reorder = useListReorder(rules.length, useCallback((from: number, to: number) => void moveRule(from, to), [moveRule]));

  if (!isSupported) {
    return (
      <SettingsSection title={t("title")} description={t("description")}>
        <div className="text-sm text-muted-foreground py-4">
          {t("not_supported")}
        </div>
      </SettingsSection>
    );
  }

  // A reload in the background (another device or tab changed the script)
  // must not take away a dialog the user is typing in: while one is open,
  // the page keeps what it has.
  const editing = showRuleModal || showSieveEditor;

  if (isLoading && !editing) {
    return (
      <SettingsSection title={t("title")} description={t("description")}>
        <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
          <Loader2 className="w-4 h-4 animate-spin" />
          {t("loading")}
        </div>
      </SettingsSection>
    );
  }

  if (error && !editing) {
    return (
      <SettingsSection title={t("title")} description={t("description")}>
        <div className="text-sm text-red-600 dark:text-red-400 py-4">
          {t("fetch_error")}
        </div>
      </SettingsSection>
    );
  }

  // The drag handles' column, kept for the rows without one so names line up.
  const anyEditable = rules.some((r) => !isReadonlyRule(r));

  return (
    <div className="space-y-6">
      <SettingsSection
        id="rules"
        title={t("title")}
        description={t("description")}
        action={!isOpaque ? (
          <Button data-search-label={t("add_rule")} onClick={() => openEditor()} data-testid="filter-new-rule">
            <Plus className="w-4 h-4 me-2" />
            {t("add_rule")}
          </Button>
        ) : undefined}
      >
        {/* The whole script was written by hand: it stays a script, opened in its editor. */}
        {isOpaque && (
          <div className="border-y border-border" data-testid="filters-script-mode">{ask.place("reset", (
          <div className="flex flex-col gap-3 py-3 @lg:flex-row @lg:items-start @lg:justify-between">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">{t("script_mode_title")}</p>
              <p className="text-sm text-muted-foreground">{t("opaque_warning")}</p>
            </div>
            <div className="flex flex-shrink-0 flex-wrap gap-2">
              <Button variant="outline" onClick={openSieveEditor}>{t("open_sieve_editor")}</Button>
              <Button variant="ghost" className="text-destructive hover:text-destructive" onClick={() => void handleResetToVisual()}>
                {t("reset_to_visual")}
              </Button>
            </div>
          </div>
          ))}</div>
        )}

        {/* Out of office answers before the rules run, from its own page. */}
        {!isOpaque && vacationEnabled && <VacationActiveRow />}

        {!isOpaque && forwardsIgnored && (
          <p className="text-sm text-amber-600 dark:text-amber-400">{t("forward_unavailable")}</p>
        )}
        {!isOpaque && tooManyForwards && (
          <p className="text-sm text-amber-600 dark:text-amber-400">{t("forward_limit", { count: redirectLimit })}</p>
        )}

        {/* For people who write the script by hand, above the list so a long one
            needn't be scrolled past. The script mode above has its own button. */}
        {!isOpaque && showRawEditor && (
          <div
            {...rawEditor.marker}
            data-search-label={t("raw_editor")}
            className="flex flex-col gap-2 py-3 @lg:flex-row @lg:items-start @lg:justify-between @lg:gap-4"
          >
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                {t("raw_editor")}
                <TermInfo id="sieve" />
              </p>
              <p className="text-xs text-muted-foreground mt-1">{t("raw_editor_warning")}</p>
            </div>
            <Button variant="outline" size="sm" className="flex-shrink-0 self-start" onClick={openSieveEditor} data-testid="filter-raw-editor">
              {t("open_sieve_editor")}
            </Button>
          </div>
        )}

        {!isOpaque && rules.length === 0 && !serverRules && orphanSections.length === 0 && (
          <p className="text-sm text-muted-foreground py-2">{t("no_rules")}</p>
        )}

        {!isOpaque && (rules.length > 0 || !!serverRules || orphanSections.length > 0) && (
          <ul className="border-t border-border" aria-label={t("rule_list")}>
            {rules.map((rule, index) => {
              const readonly = isReadonlyRule(rule);
              const summarised = rule.conditions.length > 0 && rule.actions.length > 0 && rule.origin !== "opaque";
              // A rule nobody named carries the sentence the editor made of it: the summary says the same, once.
              const unnamed = summarised && isAutomaticRuleName(rule, t);
              const script = rule.rawBlock?.trim();
              const app = originApp(rule);
              const managedBy = app ? t("managed_by_tooltip", { source: app }) : undefined;
              const open = readonly
                ? (script ? () => setScriptView({ title: rule.name, note: managedBy, script, editable: true }) : undefined)
                : () => openEditor(rule);
              const body = (
                <>
                  {!unnamed && <span className="block text-sm font-medium text-foreground truncate"><bdi>{rule.name}</bdi></span>}
                  {summarised
                    ? <RuleSummary rule={rule} primary={unnamed} />
                    : <span className="block text-sm text-muted-foreground">{t("script_rule")}</span>}
                  {/* On a phone under the rule, where there is no room beside it. */}
                  {readonly && <span className="block text-xs text-muted-foreground @lg:hidden">{app ?? t("made_elsewhere")}</span>}
                </>
              );
              return (
                <li
                  key={rule.id}
                  data-testid="filter-rule"
                  data-rule-id={rule.id}
                  {...(readonly ? { draggable: false } : reorder.rowProps(index))}
                  className={cn(
                    "group flex items-center gap-3 py-3 border-b border-border transition-colors",
                    reorder.dragOverIndex === index && "bg-primary/5",
                  )}
                >
                  {readonly ? (
                    anyEditable && <span className="w-4 flex-shrink-0 @max-lg:hidden" aria-hidden="true" />
                  ) : (
                    <span className="flex-shrink-0 cursor-grab active:cursor-grabbing text-muted-foreground hover:text-foreground @max-lg:hidden" title={t("drag_to_reorder")} aria-hidden="true">
                      <GripVertical className="w-4 h-4" />
                    </span>
                  )}
                  {open ? (
                    <button
                      type="button"
                      onClick={open}
                      className={cn("min-w-0 flex-1 text-start rounded-sm", !rule.enabled && !readonly && "opacity-60")}
                    >
                      {body}
                    </button>
                  ) : (
                    <div className="min-w-0 flex-1">{body}</div>
                  )}
                  {readonly ? (
                    <span className="flex-shrink-0 text-xs text-muted-foreground @max-lg:hidden" title={managedBy}>
                      {app ?? t("made_elsewhere")}
                    </span>
                  ) : (
                    <>
                      {/* The order decides which rule runs first: also by keyboard, and by tap on a phone. */}
                      <MoveButtons
                        index={index}
                        count={rules.length}
                        name={rule.name}
                        onMove={reorder.move}
                        toEnds
                        className="@lg:opacity-0 @lg:group-hover:opacity-100 @lg:group-focus-within:opacity-100"
                      />
                      <ToggleSwitch checked={rule.enabled} onChange={() => void handleToggle(rule.id)} ariaLabel={rule.name} />
                    </>
                  )}
                </li>
              );
            })}

            {/* Shown so nothing in the filters script runs out of the user's sight. */}
            {serverRules && (
              <li className="flex items-center gap-3 py-3 border-b border-border" data-testid="server-rules">
                {anyEditable && <span className="w-4 flex-shrink-0 @max-lg:hidden" aria-hidden="true" />}
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-foreground">{t("server_rules")}</p>
                  <p className="text-sm text-muted-foreground">{t("server_rules_description")}</p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="flex-shrink-0"
                  onClick={() => setScriptView({ title: t("server_rules"), note: t("server_rules_description"), script: serverRules, editable: false })}
                >
                  {t("show_script")}
                </Button>
              </li>
            )}

            {orphanSections.map((section) => (
              <li key={section.id} className="flex items-center gap-3 py-3 border-b border-border" data-testid="plugin-section" data-section-id={section.id}>
                {anyEditable && <span className="w-4 flex-shrink-0 @max-lg:hidden" aria-hidden="true" />}
                <button
                  type="button"
                  className="min-w-0 flex-1 text-start rounded-sm"
                  onClick={() => setScriptView({ title: tSafety("section_title", { id: section.id }), note: tSafety("section_description"), script: section.text, editable: false })}
                >
                  <span className="block text-sm font-medium text-foreground truncate" dir="auto">{tSafety("section_title", { id: section.id })}</span>
                  <span className="block text-sm text-muted-foreground">{tSafety("section_description")}</span>
                </button>
                <Button
                  variant="outline"
                  size="sm"
                  className="flex-shrink-0"
                  disabled={isSaving}
                  onClick={() => void handleRemoveSection(section.id)}
                >
                  {tSafety("section_remove")}
                </Button>
              </li>
            ))}
          </ul>
        )}

        {isSaving && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="w-4 h-4 animate-spin" />
            {t("saving")}
          </p>
        )}
      </SettingsSection>

      {showRuleModal && (
        <RuleEditor
          rule={editingRule}
          previewMatches={inboxOffer ? (r, o) => previewRule(inboxOffer.target, r, { ...o, folderId: inboxOffer.inbox.id }) : undefined}
          onDelete={editingRule ? () => {
            const id = editingRule.id;
            closeEditor();
            void handleDelete(id);
          } : undefined}
          mailboxes={mailboxes}
          maxRedirects={sieveCapabilities?.maxNumberRedirects}
          periodsSupported={supportsPeriods(sieveCapabilities?.sieveExtensions)}
          regexSupported={supportsRegex(sieveCapabilities?.sieveExtensions)}
          forwardsBefore={forwardsOfEdited.before}
          forwardsAfter={forwardsOfEdited.after}
          offerApplyToExisting={!!inboxOffer}
          applyExistingFolder={inboxOffer?.folder}
          onSave={handleSaveRule}
          onClose={closeEditor}
        />
      )}

      {scriptView && (
        <ScriptView
          title={scriptView.title}
          note={scriptView.note}
          script={scriptView.script}
          onEdit={scriptView.editable ? () => { setScriptView(null); openSieveEditor(); } : undefined}
          onClose={() => setScriptView(null)}
        />
      )}

      {showSieveEditor && (
        <SieveEditorModal
          content={rawScript}
          conflict={sieveConflict}
          onCurrentShown={() => { if (sieveConflict) dialogScript.current = sieveConflict.script; }}
          onSave={handleSaveSieve}
          onClose={closeSieveEditor}
          onValidate={handleValidate}
        />
      )}
      {ask.fallback}
    </div>
  );
}
