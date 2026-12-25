#!/usr/bin/env node
/**
 * Bring the lists of public suffixes up to date with the installed tldts:
 * the usual kinds in lib/root-domain.ts and everything else in
 * lib/public-suffixes.ts, each between the backticks of its list.
 *
 *   node scripts/generate-public-suffixes.mjs
 *
 * Taken are all rules of the ICANN section of the Public Suffix List with
 * more than one label. Of the private section, lib/root-domain.ts names the
 * registries by hand. tldts comes with the test tools and is not part of the
 * app. The output is committed; lib/__tests__/public-suffixes.test.ts fails
 * when tldts knows a suffix the lists don't have.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { domainToASCII, fileURLToPath } from 'node:url';

const trie = createRequire(import.meta.url)('tldts/dist/cjs/src/data/trie.js');
const file = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const read = (path) => fs.readFileSync(file(path), 'utf8').replace(/\r\n/g, '\n');
const ICANN = 1;

const offsets = [];
for (let edge = 0, offset = 0; edge < trie.edgeLength.length; edge += 1) {
  offsets[edge] = offset;
  offset += trie.edgeLength[edge];
}

/** The ICANN rules below `root` with more than one label, in ASCII form. @param {number} root */
function rules(root) {
  /** @type {Set<string>} */
  const found = new Set();
  /** @param {number} node @param {string} parent */
  const walk = (node, parent) => {
    for (let edge = trie.edgeStart[node]; edge < trie.edgeStart[node + 1]; edge += 1) {
      const label = trie.labelText.slice(offsets[edge], offsets[edge] + trie.edgeLength[edge]);
      // Only what isn't ASCII yet: domainToASCII reads a number as an IP address.
      const name = (/^[!-~]+$/.test(label) ? label : domainToASCII(label)) + (parent && `.${parent}`);
      if (parent && (trie.nodeFlags[trie.edgeChild[edge]] & ICANN) !== 0) found.add(name);
      walk(trie.edgeChild[edge], name);
    }
  };
  walk(root, '');
  return [...found];
}

/** The rules a list has to have, and the exceptions from its wildcards. */
export const icannSuffixes = () => ({ rules: rules(trie.rulesRoot), exceptions: rules(trie.exceptionsRoot) });

/** One line per top-level domain: it, then the names before it. */
function lines(names) {
  const byTop = new Map();
  for (const name of names) {
    const dot = name.lastIndexOf('.');
    const top = name.slice(dot + 1);
    byTop.set(top, [...(byTop.get(top) ?? []), name.slice(0, dot)]);
  }
  return [...byTop].sort(([a], [b]) => (a < b ? -1 : 1)).map(([top, before]) => `${top} ${before.sort().join(' ')}`).join('\n');
}

function replaceList(path, constant, names) {
  const source = read(path);
  const start = source.indexOf(`const ${constant} = \``);
  const end = source.indexOf('`', source.indexOf('`', start) + 1);
  if (start === -1 || end === -1) throw new Error(`${path}: no list ${constant}`);
  fs.writeFileSync(file(path), `${source.slice(0, start)}const ${constant} = \`\n${lines(names)}\n${source.slice(end)}`);
}

function generate() {
  const source = read('lib/root-domain.ts');
  const byHand = source.slice(source.indexOf('LISTED_SUFFIXES = ['), source.indexOf('];'));
  const listed = new Set([...byHand.matchAll(/"([a-z0-9.-]+)"/g)].map((match) => match[1]));
  const kinds = new Set(/USUAL_KINDS = "([a-z ]+)"/.exec(source)[1].split(' '));

  const { rules: all, exceptions } = icannSuffixes();
  const missing = all.filter((name) => !listed.has(name));
  const usual = (name) => name.split('.').length === 2 && kinds.has(name.split('.')[0]);
  replaceList('lib/root-domain.ts', 'USUAL_SUFFIXES', missing.filter(usual));
  replaceList('lib/public-suffixes.ts', 'OTHER_SUFFIXES', [
    ...missing.filter((name) => !usual(name)),
    ...exceptions.map((name) => `!${name}`),
  ]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) generate();
