import { describe, expect, it } from 'vitest';
import { includedScripts, scriptActions } from '@/lib/sieve/script-actions';
import { stalwartVacationScript } from '@/lib/filters/__tests__/sieve-mock';

const said = (source: string, scripts?: Record<string, string>) =>
  scriptActions(source, new Map(Object.entries(scripts ?? {}))).map((a) => `${a.type} ${a.value}`.trim());

describe('what a script does', () => {
  it('names forwards first, wherever they stand', () => {
    expect(said('if true { fileinto "A"; addflag ["\\\\Seen", "$label:work"]; }\nelsif true { REDIRECT :copy # why\n "bob@example.org"; stop; }'))
      .toEqual(['forward bob@example.org', 'move A', 'add_label work', 'mark_read', 'stop']);
  });

  it('reads an address written over several lines', () => {
    expect(said('redirect text:\nbob@example.org\n.\n;')[0]).toMatch(/^forward bob@example\.org/);
  });

  it('takes nothing in a string or a comment for a command', () => {
    expect(said('# redirect "a@x";\n/* discard; */ if header :is "X" "} redirect \\"no@x\\"; {" { keep; }')).toEqual(['keep']);
  });

  it('shows a command it has no words for as it is', () => {
    expect(said('notify "mailto:bob@example.org";')).toEqual(['other notify mailto:bob@example.org']);
  });

  it('leaves out a block that never runs, but not what follows it', () => {
    expect(said('if false { redirect "a@x"; if true { discard; } } elsif true { redirect "b@x"; }')).toEqual(['forward b@x']);
    expect(said('if anyof(false, true) { redirect "a@x"; }')).toEqual(['forward a@x']);
  });

  it('follows the scripts of the account it includes, also in a circle', () => {
    const scripts = { a: 'include "b";', b: 'include :personal "a"; redirect "bob@example.org";' };
    expect(said('include :personal :optional "a";', scripts)).toEqual(['forward bob@example.org']);
    expect([...includedScripts('include "a";', new Map(Object.entries(scripts))).keys()]).toEqual(['a', 'b']);
  });

  it('names a script it cannot read', () => {
    expect(said('include :personal "gone"; include :global "a";', { a: 'keep;' })).toEqual(['other include gone', 'other include a']);
  });

  it('reads the reply of Stalwart up to 1.1 and from 1.2 as nothing but a reply', () => {
    expect(said(stalwartVacationScript({ mimeBody: 'Content-Type: text/plain\r\n\r\nredirect "no@x";' }))).toEqual(['reply']);
    const managed = (body: string) => `require ["vacation", "variables"];\nset "d" "$";\nset "rule" "1 vacation 1";\n${body}`;
    expect(said(managed('if not spamtest :percent :value "ge" :comparator "i;ascii-numeric" "50" {\nvacation :mime "x";\n}\n'))).toEqual(['reply']);
    // Switched off, it stays in the script and never runs.
    expect(said(managed('if false {\nif true {\nvacation :mime "x";\n}\n}\n'))).toEqual([]);
  });
});
