// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { getConfigDir, getStateDir } from '@/lib/admin/paths';
import { getSettingsDir } from '@/lib/settings-sync';
import { getDir as getTelemetryDir } from '@/lib/telemetry/state';
import { vaultDir } from '@/lib/plugin-secrets/vault';

// Everything the server keeps lives under /app/data. The compose file has to
// persist all of it, and the image has to create each dir for the app user,
// or a fresh volume on one of them comes up root-owned and unwritable.

const ROOT = path.resolve(__dirname, '../..');

function libFiles(dir = path.join(ROOT, 'lib'), out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === '__tests__') continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) libFiles(full, out);
    else if (/\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

/** Default data dirs named in the source: <cwd>/data/<dir>, and plugin-secrets next to settings. */
function defaultDataDirs(): string[] {
  const dirs = new Set<string>();
  for (const file of libFiles()) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/cwd\(\),\s*'data',\s*'([a-z-]+)'/g)) dirs.add(m[1]);
    for (const m of text.matchAll(/'\.\.',\s*'([a-z-]+)'\)/g)) dirs.add(m[1]);
  }
  return [...dirs].sort();
}

describe('docker data dirs', () => {
  it('finds the data dirs in the source', () => {
    expect(defaultDataDirs()).toEqual(
      expect.arrayContaining(['admin', 'admin-state', 'plugin-secrets', 'settings', 'telemetry', 'version-check']),
    );
  });

  it('creates every data dir in the image for the app user', () => {
    const dockerfile = readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8');
    const run = dockerfile.match(/RUN mkdir -p ([^&]+)&&[\s\S]*?chown -R nextjs:0[^\n]*\/app\/data/);
    expect(run).not.toBeNull();
    const created = run![1].split(/[\s\\]+/).filter(Boolean);
    for (const dir of defaultDataDirs()) expect(created).toContain(`/app/data/${dir}`);
  });

  it('lets any uid in group 0 write the data dirs and the cache (#1569)', () => {
    const dockerfile = readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8');
    expect(dockerfile).toMatch(/chown -R nextjs:0 \/app\/\.next\/cache \/app\/data/);
    expect(dockerfile).toMatch(/chmod -R g=u \/app\/\.next\/cache \/app\/data/);
  });

  it('persists every data dir in docker-compose.yml, by its own volume or one on /app/data', () => {
    const compose = readFileSync(path.join(ROOT, 'docker-compose.yml'), 'utf8');
    const mounts = [...compose.matchAll(/^\s*-\s*[\w.-]+:(\/app\/data[^\s:]*)/gm)].map((m) => m[1].replace(/\/+$/, ''));
    expect(mounts.length).toBeGreaterThan(0);
    const unpersisted = defaultDataDirs().filter(
      (dir) => !mounts.includes('/app/data') && !mounts.includes(`/app/data/${dir}`),
    );
    expect(unpersisted).toEqual([]);
  });
});

describe('.env.example', () => {
  it('shows a session secret sample long enough to be accepted', () => {
    const example = readFileSync(path.join(ROOT, '.env.example'), 'utf8');
    const sample = example.match(/^#\s*SESSION_SECRET=(\S+)/m);
    expect(sample).not.toBeNull();
    expect(sample![1].length).toBeGreaterThanOrEqual(32);
    expect(example).toContain('openssl rand -hex 32');
  });
});

// Every folder the server keeps state in by default must be a volume in the
// shipped docker-compose.yml, or it is lost when the container is recreated,
// and must exist in the image, or Docker creates the empty volume owned by
// root and the app can't write to it. Plugin secrets were missing from both.

const ENV_KEYS = [
  'ADMIN_CONFIG_DIR', 'ADMIN_DATA_DIR', 'ADMIN_STATE_DIR', 'SETTINGS_DATA_DIR',
  'TELEMETRY_DATA_DIR', 'PLUGIN_SECRETS_DIR',
];
const savedEnv: Record<string, string | undefined> = {};

/** The default state folders inside the container, as the server resolves them. */
function defaultStateDirs(): string[] {
  return [getConfigDir(), getStateDir(), getSettingsDir(), getTelemetryDir(), vaultDir()]
    .map((dir) => path.resolve(dir).replace(/\\/g, '/').replace(/^[A-Za-z]:/, ''));
}

describe('docker data volumes', () => {
  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    vi.spyOn(process, 'cwd').mockReturnValue('/app');
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    vi.restoreAllMocks();
  });

  it('resolves the plugin secrets folder inside /app/data', () => {
    expect(defaultStateDirs()).toContain('/app/data/plugin-secrets');
  });

  it('mounts a volume on every default state folder in docker-compose.yml', () => {
    const compose = readFileSync(path.join(ROOT, 'docker-compose.yml'), 'utf8');
    const mounted = [...compose.matchAll(/^\s*-\s*[\w.-]+:(\/app\/[\w/.-]+?)(?::ro)?\s*$/gm)].map((m) => m[1]);
    for (const dir of defaultStateDirs()) expect(mounted).toContain(dir);
  });

  it('declares every named volume the service uses', () => {
    const compose = readFileSync(path.join(ROOT, 'docker-compose.yml'), 'utf8');
    const used = [...compose.matchAll(/^\s*-\s*([\w-]+):\/app\//gm)].map((m) => m[1]);
    const declared = compose.split(/^volumes:\s*$/m)[1] ?? '';
    for (const name of used) expect(declared).toMatch(new RegExp(`^\\s+${name}:`, 'm'));
  });
});

/** The scripts the image build can see: .dockerignore drops scripts/ and lists them one by one. */
function allowedScripts(): string[] {
  return readFileSync(path.join(ROOT, '.dockerignore'), 'utf-8')
    .split(/\r?\n/)
    .filter((line) => line.startsWith('!scripts/'))
    .map((line) => line.slice(1));
}

function relativeImports(file: string): string[] {
  const source = readFileSync(path.join(ROOT, file), 'utf-8');
  const found = source.matchAll(/(?:from\s+|import\s*\(\s*|require\(\s*|^import\s+)['"](\.{1,2}\/[^'"]+)['"]/gm);
  return [...found]
    .map((match) => path.relative(ROOT, path.resolve(ROOT, path.dirname(file), match[1])).replace(/\\/g, '/'))
    .filter((target) => existsSync(path.join(ROOT, target)));
}

/** Every file under scripts/ reachable from what the Dockerfiles run. */
function scriptsNeededBy(entries: string[]): Set<string> {
  const seen = new Set<string>();
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file) || !existsSync(path.join(ROOT, file))) continue;
    seen.add(file);
    if (/\.(mjs|cjs|js|ts)$/.test(file)) queue.push(...relativeImports(file));
  }
  return new Set([...seen].filter((file) => file.startsWith('scripts/')));
}

describe('.dockerignore', () => {
  it('lets through every script the image build imports', () => {
    const allowed = allowedScripts();
    const covered = (file: string) => allowed.some((entry) => (entry.endsWith('/') ? file.startsWith(entry) : file === entry));
    const entries = ['next.config.ts', ...allowed.filter((entry) => !entry.endsWith('/'))];
    const missing = [...scriptsNeededBy(entries)].filter((file) => !covered(file));
    expect(missing).toEqual([]);
  });

  it('sees the scripts next.config.ts imports', () => {
    expect(scriptsNeededBy(['next.config.ts'])).toContain('scripts/standalone-guard.mjs');
  });
});
