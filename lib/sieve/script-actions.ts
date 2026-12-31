/** What a script does to mail, in the order that matters to its owner. */
import type { FilterActionType } from '@/lib/jmap/sieve-types';
import { sieveTokens } from '@/lib/sieve/own-blocks';
import { stringValues } from '@/lib/sieve/scan';

export interface ScriptAction {
  /** `reply` is an auto-reply, `other` a command without words of its own. */
  type: FilterActionType | 'reply' | 'other';
  /** The address, folder, flag, or the command itself. */
  value: string;
}

/** Mail that leaves the account comes first, what hardly matters last. */
const ORDER: ScriptAction['type'][] =
  ['forward', 'reply', 'reject', 'discard', 'other', 'move', 'copy', 'add_label', 'mark_read', 'star', 'keep', 'stop'];

/** These do nothing to a message by themselves. */
const SILENT = new Set(['require', 'if', 'elsif', 'else', 'set']);

/** The commands of a script, also those in blocks, without what follows a plain `if false`. */
function commandsOf(source: string): string[][] {
  const tokens = sieveTokens(source).filter((token) => !/^(?:#|\/\*)/.test(token));
  const commands: string[][] = [];
  let current: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token !== ';' && token !== '{' && token !== '}') {
      current.push(token);
      continue;
    }
    if (token === '{' && current.join(' ').toLowerCase() === 'if false') {
      for (let depth = 1; depth > 0 && ++i < tokens.length;) {
        if (tokens[i] === '{') depth++;
        else if (tokens[i] === '}') depth--;
      }
    } else if (current.length > 0) {
      commands.push(current);
    }
    current = [];
  }
  if (current.length > 0) commands.push(current);
  return commands;
}

function actionsOf(words: string[]): ScriptAction[] {
  const command = words[0].toLowerCase();
  const strings = words.flatMap(stringValues);
  const last = strings.at(-1) ?? '';
  switch (command) {
    case 'redirect': return [{ type: 'forward', value: strings.join(' ') }];
    case 'vacation': return [{ type: 'reply', value: '' }];
    case 'reject':
    case 'ereject': return [{ type: 'reject', value: '' }];
    case 'discard': return [{ type: 'discard', value: '' }];
    case 'keep': return [{ type: 'keep', value: '' }];
    case 'stop': return [{ type: 'stop', value: '' }];
    case 'fileinto':
      return [{ type: words.some((w) => w.toLowerCase() === ':copy') ? 'copy' : 'move', value: last }];
    case 'addflag':
    case 'setflag':
      return strings.map((flag): ScriptAction => {
        if (flag.toLowerCase() === '\\seen') return { type: 'mark_read', value: '' };
        if (flag.toLowerCase() === '\\flagged') return { type: 'star', value: '' };
        return { type: 'add_label', value: flag.replace(/^\$label:/, '') };
      });
    default:
      return SILENT.has(command) ? [] : [{ type: 'other', value: [command, ...strings].join(' ') }];
  }
}

/** The account's scripts that `source` runs, and those they run. `scripts` has the texts by name. */
export function includedScripts(source: string, scripts: ReadonlyMap<string, string>): Map<string, string> {
  const found = new Map<string, string>();
  const queue = [source];
  for (const script of queue) {
    for (const words of commandsOf(script)) {
      const name = includedName(words);
      const text = name === null ? undefined : scripts.get(name);
      if (name === null || text === undefined || found.has(name)) continue;
      found.set(name, text);
      queue.push(text);
    }
  }
  return found;
}

/** Only a leading include is known to run for every sender, even after a reset. */
export function leadingInclude(source: string): string | null {
  const first = commandsOf(source).find(words => words[0].toLowerCase() !== 'require');
  return first ? includedName(first) : null;
}

/** The names of the account's scripts `source` includes itself. */
export function includedNames(source: string): string[] {
  return commandsOf(source).map(includedName).filter((name) => name !== null);
}

/** The script of the account an `include` names; null for another command and for the server's own scripts. */
function includedName(words: string[]): string | null {
  if (words[0].toLowerCase() !== 'include' || words.some((w) => w.toLowerCase() === ':global')) return null;
  return words.flatMap(stringValues).at(-1) ?? null;
}

/**
 * What `source` does, each action once, together with what the scripts it
 * includes do. An include that `scripts` does not have is an action itself.
 */
export function scriptActions(source: string, scripts: ReadonlyMap<string, string> = new Map()): ScriptAction[] {
  const found = new Map<string, ScriptAction>();
  for (const script of [source, ...includedScripts(source, scripts).values()]) {
    for (const words of commandsOf(script)) {
      const name = includedName(words);
      if (name !== null && scripts.has(name)) continue;
      for (const action of actionsOf(words)) found.set(`${action.type} ${action.value}`, action);
    }
  }
  return [...found.values()].sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type));
}

/** Literal destinations in hand-written fileinto commands, including their optional mailbox ids. */
export function fileIntoTargets(source: string) {
  return commandsOf(source).filter(words => words[0].toLowerCase() === 'fileinto').map(words => {
    const id = words.findIndex(word => word.toLowerCase() === ':mailboxid');
    return {
      mailboxId: id < 0 ? undefined : stringValues(words[id + 1] ?? '')[0],
      value: words.flatMap(stringValues).at(-1),
    };
  });
}
