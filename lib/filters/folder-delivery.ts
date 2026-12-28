import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Mailbox } from '@/lib/jmap/types';
import type { FilterAction, FilterRule } from '@/lib/jmap/sieve-types';
import { fileIntoTargets, includedNames } from '@/lib/sieve/script-actions';
import { stripRuleForMetadata } from '@/lib/sieve/generator';
import { mailboxSievePath } from './quick-rules';
import {
  FiltersChangedError, readAccountFilters, renderFiltersScript, writeFiltersScript, writeReadFilters,
  type AccountFilters,
} from './account-filters';

function editable(rule: FilterRule) {
  return rule.origin !== 'external' && rule.origin !== 'opaque';
}

/** The active script only. Saving an inactive one would turn it on. */
export async function folderDelivery(client: IJMAPClient, accountId: string, folders: Mailbox[], tree: Mailbox[]) {
  const ids = new Set(tree.map(m => m.id));
  // A tree is in parent-first order. Resolve its ancestor chain once.
  const pathById = new Map<string, string>();
  for (const folder of tree) {
    const parent = folder.parentId && pathById.get(folder.parentId);
    pathById.set(folder.id, parent ? `${parent}/${folder.name}` : mailboxSievePath(folders, folder.id));
  }
  const paths = new Set(pathById.values());
  const filters = await readAccountFilters(client, accountId);
  const { script, parsed, content, activeScriptId } = filters;
  const affected: FilterRule[] = [];
  const unchanged = new Set<string>();
  const byId = filters.capabilities?.sieveExtensions?.includes('mailboxid');
  const matches = ({ mailboxId, value }: Pick<FilterAction, 'mailboxId' | 'value'>) => {
    if (mailboxId && ids.has(mailboxId)) return true;
    // A valid id wins over a fallback path now occupied by a different folder.
    if (mailboxId && byId && folders.some(m => m.id === mailboxId)) return false;
    return !!value && paths.has(value);
  };
  const mentions = (text: string) => fileIntoTargets(text).some(matches);

  if (script && script.id === activeScriptId) {
    if (parsed.isOpaque) {
      if (mentions(content)) unchanged.add(script.name);
    } else {
      for (const rule of parsed.rules) {
        if (!rule.enabled) continue;
        if (!editable(rule)) {
          if (mentions(rule.rawBlock ?? '')) unchanged.add(rule.name || script.name);
        } else if (rule.actions.some(a => (a.type === 'move' || a.type === 'copy') && matches(a))) {
          affected.push(rule);
        }
      }
      if (mentions(parsed.serverRules ?? '')) unchanged.add(script.name);
      for (const section of parsed.pluginSections ?? []) {
        if (mentions(section.text)) unchanged.add(section.id);
      }
    }
    const names = new Set(includedNames(content));
    if (names.size) {
      const scripts = await client.getSieveScripts(accountId, { fresh: true });
      for (const name of names) {
        const included = scripts.find(s => s.name === name);
        if (!included || included.id === script.id) continue;
        const text = await client.getSieveScriptContent(included.blobId, accountId);
        if (mentions(text)) unchanged.add(name);
        for (const next of includedNames(text)) names.add(next);
      }
    }
  }

  const check = async (expected: AccountFilters) => {
    const current = await readAccountFilters(client, accountId);
    if (current.activeScriptId !== expected.activeScriptId || current.script?.id !== expected.script?.id
      || current.content !== expected.content) throw new FiltersChangedError();
  };
  const save = async (current: AccountFilters, rules: FilterRule[]) => {
    await writeReadFilters(client, current, rules, () => writeFiltersScript(
      client, accountId, renderFiltersScript(rules, current), current.script!.id, () => check(current),
    ));
  };
  const toggled = new Set(affected.map(rule => rule.id));
  if (affected.length !== toggled.size || parsed.rules.filter(r => editable(r) && toggled.has(r.id)).length !== toggled.size) {
    throw new FiltersChangedError();
  }
  const restore = async () => {
    if (!toggled.size) return;
    const current = await readAccountFilters(client, accountId);
    if (current.parsed.isOpaque || current.activeScriptId !== activeScriptId || current.script?.id !== script?.id) {
      throw new FiltersChangedError();
    }
    // Preserve unrelated edits and never turn on a replacement rule with the same id.
    const rules = current.parsed.rules;
    if (rules.filter(r => editable(r) && toggled.has(r.id)).length !== toggled.size) throw new FiltersChangedError();
    for (const previous of affected) {
      const now = rules.find(r => r.id === previous.id);
      if (!now || !editable(now) || JSON.stringify(stripRuleForMetadata({ ...now, enabled: true }))
        !== JSON.stringify(stripRuleForMetadata(previous))) throw new FiltersChangedError();
    }
    if (rules.some(r => editable(r) && toggled.has(r.id) && !r.enabled)) {
      await save(current, rules.map(r => editable(r) && toggled.has(r.id) ? { ...r, enabled: true } : r));
    }
  };

  return {
    disabled: affected.map(r => r.name || r.actions.find(matches)?.value || script!.name),
    unchanged: [...unchanged],
    async disable() {
      if (!affected.length) return check(filters);
      await save(filters, parsed.rules.map(r => affected.includes(r) ? { ...r, enabled: false } : r));
    },
    restore,
  };
}
