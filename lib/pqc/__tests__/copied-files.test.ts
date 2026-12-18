/**
 * @vitest-environment node
 */
// Three other Bulwark repos sign and check with a copy of lib/pqc and test
// against the same vector files. Each sync script records the hashes below in
// that repo's webmail-hashes.json. When one of the files changes here, this
// fails, so no copy can go stale unnoticed.
//
// - The desktop app: update manifests (bulwarkmail/desktop src/main/pqc, made
//   by its scripts/sync-webmail-pqc.mjs).
// - The extension directory (its lib/webmail-compat/pqc, made by its
//   scripts/sync-webmail-compat.mjs).
// - The licensing service: BWL2 licences (its lib/webmail-compat/pqc, made by
//   its scripts/sync-webmail-compat.mjs). Both repos test the same licence
//   vectors.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** The lib/pqc files every copy is made from. */
const PQC: Record<string, string> = {
  'lib/pqc/bytes.ts': '668f19461478f7cef2fea788801822f627cb07e258f5bcc2dfa73418b0f070eb',
  'lib/pqc/ids.ts': 'a9dfc560ae5bbaae1017626e13347c8dd1ef701d42d5e303f7ad2344d1bbb760',
  'lib/pqc/signature.ts': '01a0f78c5ca488187e0a3569805f70ddf42e6c2fddbd27d4623cc8bffacd0d5f',
  'lib/pqc/__tests__/fixtures/mldsa65-ed25519.bulwark.json': 'aedbd7defeeea816f623782b76ced8dc1c6a5d3dbf91756cbed15b64497f2d41',
};

/** The hashes each copy was made from: LF line endings, as the sync scripts hash. */
const COPIES: { name: string; files: Record<string, string>; fix: string }[] = [
  {
    name: 'the desktop app',
    files: PQC,
    fix: 'In the desktop repo run "node scripts/sync-webmail-pqc.mjs <this checkout>", commit it there, '
      + 'then put the new hash from its src/main/pqc/webmail-hashes.json here.',
  },
  {
    name: 'the extension directory',
    files: { ...PQC, 'lib/admin/__tests__/fixtures/directory-signing.vectors.json': '9cb2ab8b4d4d5a416f83cfaebccd99c66d6ad01805891c62d29d64076b212042' },
    fix: 'In the extension directory run "node scripts/sync-webmail-compat.mjs <this checkout> pqc" '
      + '(for directory-signing.vectors.json: copy the directory\'s tests/fixtures file here instead), commit it there, '
      + 'then put the new hash from its lib/webmail-compat/pqc/webmail-hashes.json here.',
  },
  {
    name: 'the licensing service',
    files: { ...PQC, 'lib/license/__tests__/fixtures/licence-signing.vectors.json': '3673785976af99e2dced70e14c7e4f78842abf1b004271e448aebf577f762fb1' },
    fix: 'In the licensing service run "node scripts/sync-webmail-compat.mjs <this checkout>" '
      + '(for licence-signing.vectors.json: copy the licensing service\'s tests/fixtures file here instead), commit it there, '
      + 'then put the new hash from its lib/webmail-compat/pqc/webmail-hashes.json here.',
  },
];

const lfHash = (text: string) => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');

describe.each(COPIES.map((copy) => [copy.name, copy] as const))('the files %s copies', (name, copy) => {
  it.each(Object.entries(copy.files))(`%s is what ${name} copied`, (file, hash) => {
    expect(lfHash(readFileSync(file, 'utf8')), `${file} changed. ${copy.fix}`).toBe(hash);
  });
});
