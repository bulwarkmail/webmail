import type { SieveScript } from '@/lib/jmap/core/sieve';
import {
  FILTERS_SCRIPT_NAME, findServerVacationScript, isManagedScriptName, isServerVacationScript,
} from '@/lib/sieve/generator';
import { parseScript, type ParseResult } from '@/lib/sieve/parser';

export interface PickedScript {
  /** The script that holds the user's filters; null when there is none. */
  script: SieveScript | null;
  /** Its content ('' without a script). */
  content: string;
  parsed: ParseResult;
  /** No script is on, there are several, and nothing tells which one ran: `script` may be an old one. */
  unsure: boolean;
}

/**
 * The one of an account's scripts that holds the user's filters: the active
 * one, else the one that was (`lastActive`), else one that shows Bulwark had
 * it running, else the one with Bulwark's own name. Only one script can be
 * active, and an automatic reply set in another client takes that place.
 *
 * Where it is `unsure`, `script` must not be switched on without the user's
 * word. `shown` is the one the user looks at then.
 */
export async function pickFiltersScript(
  scripts: readonly SieveScript[],
  read: (script: SieveScript) => Promise<string>,
  { lastActive = null, shown = null }: { lastActive?: string | null; shown?: string | null } = {},
): Promise<PickedScript> {
  const filters = scripts.filter(s => !isServerVacationScript(s.name));
  const open = async (script: SieveScript, unsure = false): Promise<PickedScript> => {
    const content = await read(script);
    return { script, content, parsed: parseScript(content), unsure };
  };
  const known = filters.find(s => s.isActive) ?? filters.find(s => s.id === lastActive);
  if (known) return open(known);
  const first = filters.find(s => s.name === FILTERS_SCRIPT_NAME) ?? filters[0];
  if (!first) return { script: null, content: '', parsed: { rules: [], isOpaque: false, externalRequires: [] }, unsure: false };
  if (filters.length === 1) return open(first);

  // Stalwart 1.2 makes "managed" the active script only when the one before
  // did not include it, so there an include says nothing.
  const server = findServerVacationScript(scripts);
  const includeTells = !server || !isManagedScriptName(server.name);
  const wasRunning = ({ parsed: p }: PickedScript) =>
    (includeTells && !!p.includeVacation) || !!p.vacationForward?.enabled || !!p.vacationAudience || !!p.serverRules;
  for (const script of [first, ...filters.filter(s => s !== first)]) {
    const picked = await open(script);
    if (wasRunning(picked)) return picked;
  }
  // Without a sign, Bulwark's own script is still the likely one.
  if (first.name === FILTERS_SCRIPT_NAME) return open(first);
  return open(filters.find(s => s.id === shown) ?? first, true);
}
