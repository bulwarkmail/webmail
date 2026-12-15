/**
 * @vitest-environment node
 */
// The desktop app signs and checks its update manifests with a copy of these
// files (bulwarkmail/desktop src/main/pqc, made by its
// scripts/sync-webmail-pqc.mjs, which records the hashes below in its
// webmail-hashes.json). When one of them changes here, this fails, so the
// desktop's copy can't go stale unnoticed.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** The hashes the desktop's copy was made from: LF line endings, as the sync script hashes. */
const COPIED_TO_DESKTOP: Record<string, string> = {
  'lib/pqc/bytes.ts': '668f19461478f7cef2fea788801822f627cb07e258f5bcc2dfa73418b0f070eb',
  'lib/pqc/ids.ts': 'a9dfc560ae5bbaae1017626e13347c8dd1ef701d42d5e303f7ad2344d1bbb760',
  'lib/pqc/signature.ts': '01a0f78c5ca488187e0a3569805f70ddf42e6c2fddbd27d4623cc8bffacd0d5f',
  'lib/pqc/__tests__/fixtures/mldsa65-ed25519.bulwark.json': 'aedbd7defeeea816f623782b76ced8dc1c6a5d3dbf91756cbed15b64497f2d41',
};

const lfHash = (text: string) => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');

describe('the files the desktop app copies', () => {
  it.each(Object.entries(COPIED_TO_DESKTOP))('%s is what the desktop copied', (file, hash) => {
    expect(
      lfHash(readFileSync(file, 'utf8')),
      `${file} changed. In the desktop repo run "node scripts/sync-webmail-pqc.mjs <this checkout>", commit it there, `
        + 'then put the new hash from its src/main/pqc/webmail-hashes.json here.',
    ).toBe(hash);
  });
});
