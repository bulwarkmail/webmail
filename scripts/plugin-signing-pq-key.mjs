#!/usr/bin/env node
// Writes a new hybrid (ML-DSA-65 + Ed25519) plugin signing key file for
// PLUGIN_SIGNING_PQ_KEY_FILE, in the format lib/admin/plugin-signing.ts reads:
//
//   {"alg":"mldsa65-ed25519","secretKey":"<base64 of 64 random bytes>"}
//
//   node scripts/plugin-signing-pq-key.mjs /run/secrets/plugin-signing-pq.key
//
// Owner-only (0600), and never over an existing file: a key that signed
// installed plugins must not be replaced by accident. Needs nothing but Node.

import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const file = process.argv[2];
if (!file) {
  console.error('Usage: node scripts/plugin-signing-pq-key.mjs <file>');
  process.exit(64);
}
const secretKey = randomBytes(64);
try {
  writeFileSync(file, `${JSON.stringify({ alg: 'mldsa65-ed25519', secretKey: secretKey.toString('base64') })}\n`, { mode: 0o600, flag: 'wx' });
} catch (error) {
  console.error(error.code === 'EEXIST' ? `${file} already exists; not replacing a signing key.` : `Could not write ${file}: ${error.message}`);
  process.exit(1);
} finally {
  secretKey.fill(0);
}
console.log(`Wrote ${file}. Point PLUGIN_SIGNING_PQ_KEY_FILE at it, give every instance the same file, and keep a backup.`);
