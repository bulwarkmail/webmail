import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Mailbox } from '@/lib/jmap/types';
import type { FilterAction, FilterRule } from '@/lib/jmap/sieve-types';
import { fileIntoTargets, includedNames } from '@/lib/sieve/script-actions';
import { stripRuleForMetadata } from '@/lib/sieve/generator';
import { trashIds } from '@/lib/folder-trash';
import { undoHistory } from '@/lib/undo-history';
import {
  FiltersChangedError, readAccountFilters, renderFiltersScript, restoreAccountFilters, writeFiltersScript, writeReadFilters,
  type AccountFilters, type FiltersChange,
} from './account-filters';

function editable(rule: FilterRule) {
  return rule.origin !== 'external' && rule.origin !== 'opaque';
}

const delivery = (a: FilterAction) => a.type === 'move' || a.type === 'copy';
const identity = (rule: FilterRule) => JSON.stringify(stripRuleForMetadata({ ...rule, enabled: true }));

// One lookup for both Sieve hierarchy delimiters. A literal name containing a
// dot can also be a path. Don't resume delivery to an ambiguous destination.
function destinations(folders: Mailbox[], byId: boolean) {
  const ids = new Map(folders.map(m => [m.id, m]));
  const paths = new Map<string, Set<string>>();
  for (const m of folders) {
    const names: string[] = [];
    const seen = new Set<string>();
    for (let node: Mailbox | undefined = m; node && !seen.has(node.id); node = ids.get(node.parentId ?? '')) {
      seen.add(node.id);
      names.push(node.role === 'inbox' ? 'INBOX' : node.name);
    }
    names.reverse();
    for (const separator of ['/', '.']) {
      const path = names.join(separator);
      const targets = paths.get(path) ?? new Set<string>();
      targets.add(m.id);
      paths.set(path, targets);
    }
  }
  return ({ mailboxId, value }: Pick<FilterAction, 'mailboxId' | 'value'>) => {
    const path = value?.replace(/^inbox(?=[./]|$)/i, 'INBOX');
    if (mailboxId && ids.has(mailboxId) && byId) return [mailboxId];
    const targets = new Set(path ? paths.get(path) : []);
    if (mailboxId && ids.has(mailboxId)) targets.add(mailboxId);
    return [...targets];
  };
}

interface PendingRule {
  rule: FilterRule;
  change: FiltersChange & { count: number };
  replacements: Map<string, string>;
}

// A second folder can share a rule already turned off by the first. Only the
// live Undo actions for this account can pass that rule on to another Undo.
const pending = new WeakMap<() => void, { client: IJMAPClient; rules: PendingRule[] }>();

export async function folderDelivery(client: IJMAPClient, accountId: string, folders: Mailbox[], tree: Mailbox[]) {
  const ids = new Set(tree.map(m => m.id));
  const filters = await readAccountFilters(client, accountId);
  const { script, parsed, content, activeScriptId } = filters;
  const affected: FilterRule[] = [];
  const unchanged = new Set<string>();
  const byId = !!filters.capabilities?.sieveExtensions?.includes('mailboxid');
  const resolve = destinations(folders, byId);
  const matches = (action: Pick<FilterAction, 'mailboxId' | 'value'>) => resolve(action).some(id => ids.has(id));
  const mentions = (text: string) => fileIntoTargets(text).some(matches);
  const previous = undoHistory().flatMap(entry => {
    const saved = pending.get(entry.run);
    return saved?.client === client ? saved.rules.filter(({ change }) =>
      change.accountId === accountId && change.scriptId === activeScriptId) : [];
  });
  const inherited: PendingRule[] = [];
  let incomplete = false;
  const names = new Set<string>();
  if (script && script.id === activeScriptId) {
    if (parsed.isOpaque) {
      if (mentions(content)) unchanged.add(script.name);
    } else {
      for (const rule of parsed.rules) {
        if (!editable(rule)) {
          if (rule.enabled && mentions(rule.rawBlock ?? '')) unchanged.add(rule.name || script.name);
        } else if (rule.actions.some(a => delivery(a) && matches(a))) {
          if (rule.enabled) affected.push(rule);
          else {
            const saved = previous.find(p => p.rule.id === rule.id && identity(p.rule) === identity(rule));
            if (saved) inherited.push(saved);
          }
        }
      }
      if (mentions(parsed.serverRules ?? '')) unchanged.add(script.name);
      for (const section of parsed.pluginSections ?? []) {
        if (mentions(section.text)) unchanged.add(section.id);
      }
    }
    for (const name of includedNames(content)) names.add(name);
  }
  if (names.size || (activeScriptId && activeScriptId !== script?.id)) {
    const scripts = await client.getSieveScripts(accountId, { fresh: true });
    const managed = scripts.find(s => s.id === activeScriptId && s.id !== script?.id);
    if (managed) names.add(managed.name);
    for (const name of names) {
      const included = scripts.find(s => s.name === name);
      if (!included || (included.id === script?.id && script.id === activeScriptId)) continue;
      try {
        const text = included.id === script?.id ? content : await client.getSieveScriptContent(included.blobId, accountId);
        if (mentions(text)) unchanged.add(name);
        for (const next of includedNames(text)) names.add(next);
      } catch {
        incomplete = true;
      }
    }
  }

  const check = async (expected: AccountFilters) => {
    const current = await readAccountFilters(client, accountId);
    if (current.activeScriptId !== expected.activeScriptId || current.script?.id !== expected.script?.id
      || current.content !== expected.content) throw new FiltersChangedError();
  };
  const save = (current: AccountFilters, rules: FilterRule[]) =>
    writeReadFilters(client, current, rules, () => writeFiltersScript(
      client, accountId, renderFiltersScript(rules, current), current.script!.id, () => check(current),
    ));

  const toggled = new Set(affected.map(rule => rule.id));
  if (affected.length !== toggled.size || parsed.rules.filter(r => editable(r) && toggled.has(r.id)).length !== toggled.size) {
    throw new FiltersChangedError();
  }

  const resume: PendingRule[] = [];
  return {
    disabled: affected.map(r => r.name || r.actions.find(matches)?.value || script!.name),
    unchanged: [...unchanged],
    incomplete,
    async disable() {
      if (!affected.length) return check(filters);
      const written = await save(filters, parsed.rules.map(r => affected.includes(r) ? { ...r, enabled: false } : r));
      const change = { count: toggled.size, accountId, scriptId: written.scriptId, written: written.content,
        previous: { scriptId: script!.id, content, activeScriptId } };
      for (const rule of affected) resume.push({ rule, change, replacements: new Map() });
    },
    remember(undo: () => void) {
      // Only a successful move shares Undo. Rollback restores just this move's rules.
      resume.push(...inherited);
      if (resume.length) pending.set(undo, { client, rules: resume });
    },
    async restore(all: Mailbox[], changes = new Map<string, string>()) {
      if (!resume.length) return;
      const current = await readAccountFilters(client, accountId);
      if (current.parsed.isOpaque || current.activeScriptId !== activeScriptId || current.script?.id !== script?.id) {
        throw new FiltersChangedError();
      }
      const inTrash = trashIds(all);
      const targets = destinations(all, byId);
      const rules = [...current.parsed.rules];
      let blocked = false;
      let modified = false;
      for (const { rule, replacements } of resume) {
        const found = rules.filter(r => r.id === rule.id && editable(r));
        if (found.length !== 1 || identity(found[0]) !== identity(rule)) throw new FiltersChangedError();
        for (const action of rule.actions) {
          if (!delivery(action) || !action.mailboxId) continue;
          const next = changes.get(replacements.get(action.mailboxId) ?? action.mailboxId);
          if (next) replacements.set(action.mailboxId, next);
        }
        const actions = rule.actions.map(a => delivery(a) && a.mailboxId && replacements.has(a.mailboxId)
          ? { ...a, mailboxId: replacements.get(a.mailboxId) } : a);
        if (actions.filter(delivery).some(a => {
          const ids = targets(a);
          return ids.length !== 1 || inTrash.has(ids[0]) || (byId && a.mailboxId && ids[0] !== a.mailboxId);
        })) {
          blocked = true;
          continue;
        }
        if (found[0].enabled) continue;
        rules[rules.indexOf(found[0])] = { ...found[0], enabled: true, actions };
        modified = true;
      }
      const { change } = resume[0];
      if (modified && !blocked && current.content === change.written
        && resume.every(r => r.change === change && !r.replacements.size)
        && change.count === resume.length) {
        await writeReadFilters(client, current, rules, async () => {
          await check(current);
          await restoreAccountFilters(client, change);
        });
      } else if (modified) await save(current, rules);
      if (blocked) throw new FiltersChangedError();
    },
  };
}
