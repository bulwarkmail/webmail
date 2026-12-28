// Builds the plugin sandbox document's script and stylesheet into
// public/plugin-sandbox-assets/, with a manifest.json naming them for
// lib/plugin-sandbox/sandbox-document.ts.
//
// Every plugin iframe loads these. They used to come from a Next page, so
// each frame also loaded, parsed and hydrated Next's client router, and the
// server rendered the page for every frame. Sandboxed frames have opaque
// origins, so the browser's code cache never helps: what a frame loads, it
// parses again, on the host page's main thread.
//
//   node scripts/build-plugin-sandbox.mjs                  (npm run build)
//   node scripts/build-plugin-sandbox.mjs --watch -- <cmd>  (npm run dev: rebuild
//     when one of the sandbox's sources changes, while <cmd> runs)

import { build } from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_OUTDIR = path.join(root, 'public', 'plugin-sandbox-assets');

// components/icons imports a few hundred Tabler icons by name, and for any
// other name `import('@tabler/icons-react')` loads all of them. Both went
// through the package's entry module, which also exports the namespace of
// every icon, so all 5000 icons (2.6 MB) ended up in a chunk every frame
// loaded. Like Next's optimizePackageImports, named imports and re-exports
// are pointed at the icons' own files; only the dynamic import gets them all.
const tablerDir = path.join(root, 'node_modules/@tabler/icons-react/dist/esm');
const tablerFiles = new Map();
for (const m of (await readFile(path.join(tablerDir, 'tabler-icons-react.mjs'), 'utf8'))
  .matchAll(/export \{([^}]+)\} from '\.\/icons\/([^']+)';/g)) {
  for (const spec of m[1].split(',')) {
    const name = spec.trim().match(/^default as (\w+)$/)?.[1];
    if (name) tablerFiles.set(name, path.join(tablerDir, 'icons', m[2]).replace(/\\/g, '/'));
  }
}
function splitTablerSpecifiers(keyword, specs, from) {
  return specs.split(',').map((s) => s.trim()).filter(Boolean).map((spec) => {
    const [imported, local = imported] = spec.split(/\s+as\s+/);
    const file = tablerFiles.get(imported);
    if (!file) return `${keyword} { ${spec} } from '${from}';`;
    return keyword === 'import'
      ? `import ${local} from '${file}';`
      : `export { default as ${local} } from '${file}';`;
  }).join('\n');
}
const tablerPerIcon = {
  name: 'tabler-per-icon',
  setup(b) {
    b.onResolve({ filter: /^@tabler\/icons-react$/ }, (args) =>
      args.kind === 'dynamic-import' ? { path: 'all-icons', namespace: 'tabler-all' } : undefined);
    b.onLoad({ filter: /.*/, namespace: 'tabler-all' }, () => ({
      contents: `export * as icons from '${tablerDir.replace(/\\/g, '/')}/icons/index.mjs';\n`
        + `export * as iconsList from '${tablerDir.replace(/\\/g, '/')}/icons-list.mjs';\n`,
      resolveDir: root,
    }));
    b.onLoad({ filter: /[\\/](components|lib)[\\/].*\.tsx?$/ }, async (args) => {
      const source = await readFile(args.path, 'utf8');
      if (!source.includes('@tabler/icons-react')) return undefined;
      const contents = source.replace(
        /\b(import|export)\s*\{([^}]*)\}\s*from\s*['"]@tabler\/icons-react['"];?/g,
        (_, keyword, specs) => splitTablerSpecifiers(keyword, specs, '@tabler/icons-react'),
      );
      return { contents, loader: args.path.endsWith('.tsx') ? 'tsx' : 'ts' };
    });
  },
};

// Slot frames always draw, so their runtime takes the renderer (React DOM and
// the kit) in its own entry instead of importing it on demand: built apart,
// the slot frame loads one entry and the few chunks it shares with what stays
// lazy, where it used to load fourteen files (the runtime, its chunks, the
// renderer's, and the bundle check's post-quantum code, which only frames on
// the plugin origin use). Every file is a round trip in every frame: an
// opaque origin never gets anything from the HTTP cache.
// The kit's date fields, colour swatches and Markdown (17 kB) come with it:
// kept lazy, they split React, the icons and the kit's helpers into eight
// shared chunks the slot frame loaded anyway. The bundle check (post-quantum
// code) and the all-icons chunk stay on demand.
const EAGER_IN_SLOT = new Map([
  [/[\\/]lib[\\/]plugin-sandbox[\\/]runtime\.tsx$/, ['./slot-renderer']],
  [/[\\/]lib[\\/]plugin-sandbox[\\/]ui-kit[\\/]lazy\.tsx$/, ['./date-fields', './markdown', './color-swatches']],
]);
const eagerSlotRenderer = {
  name: 'eager-slot-renderer',
  setup(b) {
    for (const [filter, specs] of EAGER_IN_SLOT) {
      b.onLoad({ filter }, async (args) => {
        let source = await readFile(args.path, 'utf8');
        const head = [];
        specs.forEach((spec, i) => {
          const call = `import('${spec}')`;
          if (!source.includes(call)) throw new Error(`${path.basename(args.path)} no longer loads ${spec} with ${call}`);
          head.push(`import * as __eager${i} from '${spec}';`);
          source = source.split(call).join(`Promise.resolve(__eager${i})`);
        });
        return { contents: `${head.join('\n')}\n${source}`, loader: 'tsx', resolveDir: path.dirname(args.path) };
      });
    }
  },
};

/**
 * The plugin signing keys this build pins (lib/plugin-sandbox/pinned-signing-keys.ts),
 * '' for none: from the environment, or from the .env files as Next reads them
 * for the page. Next is started after this script and reads them itself, so
 * nothing of them stays in the environment here.
 */
export function pinnedSigningKeysOfBuild({ dir = root, dev = false } = {}) {
  const name = 'NEXT_PUBLIC_PLUGIN_SIGNING_KEYS';
  if (process.env[name] !== undefined) return process.env[name];
  const before = { ...process.env };
  try {
    const { loadEnvConfig } = createRequire(createRequire(import.meta.url).resolve('next/dist/bin/next'))('@next/env');
    const { loadedEnvFiles } = loadEnvConfig(dir, dev, { info() {}, error: console.error }, true);
    // The first file that names it wins, as in Next.
    return loadedEnvFiles.find((file) => file.env[name] !== undefined)?.env[name] ?? '';
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
    Object.assign(process.env, before);
  }
}

/** The pin to build in. One without a valid key would start no plugin, so the build stops. */
function usablePinOfBuild(options) {
  const pin = pinnedSigningKeysOfBuild(options);
  const entries = pin.split(/[\s,]+/).filter(Boolean);
  // An Ed25519 public key, or ML-DSA-65 and Ed25519 together.
  if (entries.length > 0 && !entries.some((key) => [32, 1952 + 32].includes(Buffer.from(key, 'base64').length))) {
    throw new Error('NEXT_PUBLIC_PLUGIN_SIGNING_KEYS holds no valid key. Take the keys from /api/plugin-signing-pubkey of the running server, or leave it empty');
  }
  return pin;
}

/**
 * Build into `outdir` (emptied first). Resolves with the file names and
 * esbuild's metafile outputs.
 */
export async function buildPluginSandbox({ outdir = DEFAULT_OUTDIR, clean = true, dev = false } = {}) {
  const pinnedKeys = usablePinOfBuild({ dev });
  // A rebuild under `next dev` keeps the old files: the manifest, written
  // last, switches frames over, and one loading meanwhile still finds its files.
  if (clean) await rm(outdir, { recursive: true, force: true });
  await mkdir(outdir, { recursive: true });

  // ES modules so the rarely used parts (every Tabler icon, for an icon name
  // the kit doesn't ship) stay in chunks that load on demand.
  const options = {
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    outdir,
    entryNames: '[name]-[hash]',
    chunkNames: 'chunk-[hash]',
    minify: true,
    legalComments: 'none',
    jsx: 'automatic',
    // The frames on the plugin origin check their key against the build's pin
    // (lib/plugin-sandbox/pinned-signing-keys.ts); there is no `process` there.
    define: {
      'process.env.NODE_ENV': '"production"',
      'process.env.NEXT_PUBLIC_PLUGIN_SIGNING_KEYS': JSON.stringify(pinnedKeys),
    },
    alias: { '@': root },
    loader: { '.css': 'empty' },
    metafile: true,
    logLevel: 'warning',
  };
  const entry = path.join(root, 'lib/plugin-sandbox/sandbox-entry.ts');
  const js = await build({ ...options, entryPoints: { runtime: entry }, plugins: [tablerPerIcon] });
  const slotJs = await build({ ...options, entryPoints: { slot: entry }, entryNames: 'slot-[hash]', plugins: [eagerSlotRenderer, tablerPerIcon] });
  // esbuild names the module of every dynamic import an entry point too: the
  // document's script is the one built from sandbox-entry.ts.
  const entryOf = (built) => Object.entries(built.metafile.outputs)
    .find(([, out]) => out.entryPoint && /(^|[\\/])lib[\\/]plugin-sandbox[\\/]sandbox-entry\.ts$/.test(out.entryPoint))?.[0];
  const script = entryOf(js);
  const slotScript = entryOf(slotJs);
  if (!script || !slotScript) throw new Error('esbuild produced no entry chunk');

  // The UI kit's styles, through the same Tailwind setup as the app's CSS.
  const cssPath = path.join(root, 'app/(sandbox)/plugin-kit.css');
  const css = await postcss([tailwind({ optimize: { minify: true } })]).process(await readFile(cssPath, 'utf8'), { from: cssPath });
  const style = `kit-${createHash('sha256').update(css.css).digest('hex').slice(0, 12)}.css`;
  await writeFile(path.join(outdir, style), css.css);

  // The chunks the script imports statically, so the document can fetch them
  // with it instead of after it has been parsed.
  const outputs = new Map([...Object.entries(js.metafile.outputs), ...Object.entries(slotJs.metafile.outputs)].map(([f, o]) => [path.basename(f), o]));
  const closure = (name, into) => {
    for (const imp of outputs.get(name)?.imports ?? []) {
      const dep = path.basename(imp.path);
      if (imp.kind !== 'import-statement' || into.includes(dep)) continue;
      into.push(dep);
      closure(dep, into);
    }
    return into;
  };
  const preload = closure(path.basename(script), []);
  // A slot frame's own script and the chunks it imports statically.
  const slotPreload = closure(path.basename(slotScript), []);

  const manifest = { script: path.basename(script), style, preload, slotScript: path.basename(slotScript), slotPreload };
  await writeFile(path.join(outdir, 'manifest.json'), `${JSON.stringify(manifest)}\n`);
  const inputs = [...new Set([...Object.keys(js.metafile.inputs), ...Object.keys(slotJs.metafile.inputs)])].map((f) => path.resolve(root, f));
  inputs.push(cssPath, path.join(root, 'app/theme-inline.css'));
  return { ...manifest, outputs: { ...js.metafile.outputs, ...slotJs.metafile.outputs }, css: css.css, inputs };
}

function report({ outputs, style, css }) {
  const sizes = Object.entries(outputs).filter(([f]) => f.endsWith('.js')).map(([f, o]) => `${path.basename(f)} ${o.bytes}`);
  console.log(`[build-plugin-sandbox] ${sizes.join(', ')}, ${style} ${css.length}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dev = args.includes('--watch');
  let built = await buildPluginSandbox({ dev });
  report(built);
  if (dev) {
    let timer = null;
    let running = false;
    const rebuild = async () => {
      if (running) { timer = setTimeout(rebuild, 200); return; }
      running = true;
      try { built = await buildPluginSandbox({ clean: false, dev }); report(built); } catch (err) { console.error('[build-plugin-sandbox]', err.message); }
      running = false;
    };
    for (const dir of ['app', 'components', 'lib', 'i18n']) {
      watch(path.join(root, dir), { recursive: true }, (_event, file) => {
        if (!file || !built.inputs.includes(path.join(root, dir, file))) return;
        clearTimeout(timer);
        timer = setTimeout(rebuild, 200);
      });
    }
    const dash = args.indexOf('--');
    if (dash >= 0 && args.length > dash + 1) {
      const [cmd, ...cmdArgs] = args.slice(dash + 1);
      // npm puts node_modules/.bin on PATH; on Windows those are .cmd shims.
      const child = spawn(cmd, cmdArgs, { stdio: 'inherit', shell: process.platform === 'win32' });
      child.on('exit', (code) => process.exit(code ?? 0));
      for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
    }
  }
}
