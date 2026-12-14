/**
 * @vitest-environment node
 */
// The extension directory signs with a copy of these files and tests against
// the same vector files (its lib/webmail-compat/pqc, made by its
// scripts/sync-webmail-compat.mjs, which records the hashes below in its
// webmail-hashes.json). When one of them changes here, this fails, so the
// directory's copy can't go stale unnoticed.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** The hashes the directory's copy was made from: LF line endings, as the sync script hashes. */
const COPIED_TO_DIRECTORY: Record<string, string> = {
  'lib/pqc/bytes.ts': '668f19461478f7cef2fea788801822f627cb07e258f5bcc2dfa73418b0f070eb',
  'lib/pqc/ids.ts': 'a9dfc560ae5bbaae1017626e13347c8dd1ef701d42d5e303f7ad2344d1bbb760',
  'lib/pqc/signature.ts': '3dc0fc59dd457db8a519327fbe5ba93694d1720fad7fa9b173e7e50ac1d9a5c3',
  'lib/pqc/__tests__/fixtures/mldsa65-ed25519.bulwark.json': 'aedbd7defeeea816f623782b76ced8dc1c6a5d3dbf91756cbed15b64497f2d41',
  'lib/admin/__tests__/fixtures/directory-signing.vectors.json': '9cb2ab8b4d4d5a416f83cfaebccd99c66d6ad01805891c62d29d64076b212042',
};

const lfHash = (text: string) => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');

describe("the files the extension directory copies", () => {
  it.each(Object.entries(COPIED_TO_DIRECTORY))('%s is what the directory copied', (file, hash) => {
    expect(
      lfHash(readFileSync(file, 'utf8')),
      `${file} changed. In the extension directory run "node scripts/sync-webmail-compat.mjs <this checkout> pqc" `
        + '(for directory-signing.vectors.json: copy the directory\'s tests/fixtures file here instead), commit it there, '
        + 'then put the new hash from its lib/webmail-compat/pqc/webmail-hashes.json here.',
    ).toBe(hash);
  });
});
