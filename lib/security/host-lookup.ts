import { readFile } from 'node:fs/promises';
import { lookup, Resolver } from 'node:dns/promises';
import type { LookupAddress, LookupOptions } from 'node:dns';
import { isIP } from 'node:net';
import path from 'node:path';
import { IS_DESKTOP_BUILD } from '@/lib/desktop/flag';

/**
 * The addresses of a host that a mail, a DNS record or a user named.
 *
 * The system's lookup (`dns.lookup`) runs on threads the whole process
 * shares, two at a time by default, and keeps one until the name server
 * answers or the system gives up. The mail server's name waits in the same
 * queue. So these names are asked for with a resolver of their own, which
 * needs no thread and has a deadline.
 *
 * The system's lookup still answers where the two would differ: a name in the
 * hosts file, a computer whose DNS server the resolver doesn't reach, and the
 * desktop app, which has one user and follows the computer's network settings.
 */

const QUERY_TIMEOUT_MS = 2000;
const QUERY_TRIES = 2;
/** For one name, however many name servers the system lists. */
const DEADLINE_MS = 8000;
const NO_SUCH_HOST = new Set(['ENOTFOUND', 'ENODATA', 'EBADNAME']);

function hostsFile(): string {
  return process.platform === 'win32'
    ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'drivers', 'etc', 'hosts')
    : '/etc/hosts';
}

async function inHostsFile(hostname: string): Promise<boolean> {
  const text = await readFile(hostsFile(), 'utf8').catch(() => '');
  return text.split('\n').some((line) =>
    line.split('#', 1)[0].trim().split(/\s+/).slice(1).some((name) => name.toLowerCase() === hostname));
}

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;

/** Every address of `hostname`, IPv4 first. Fails with the codes of the system's lookup. */
export async function lookupHost(
  hostname: string,
  options: Pick<LookupOptions, 'family' | 'hints'> = {},
): Promise<LookupAddress[]> {
  const system = () => lookup(hostname, { family: options.family, hints: options.hints, all: true, verbatim: true });
  if (IS_DESKTOP_BUILD || isIP(hostname) || await inHostsFile(hostname.toLowerCase().replace(/\.$/, ''))) return system();

  const resolver = new Resolver({ timeout: QUERY_TIMEOUT_MS, tries: QUERY_TRIES });
  const deadline = setTimeout(() => resolver.cancel(), DEADLINE_MS);
  const wants = (family: 4 | 6) => !options.family || options.family === family || options.family === `IPv${family}`;
  const answers = await Promise.allSettled([
    ...(wants(4) ? [resolver.resolve4(hostname).then((all) => all.map((address) => ({ address, family: 4 })))] : []),
    ...(wants(6) ? [resolver.resolve6(hostname).then((all) => all.map((address) => ({ address, family: 6 })))] : []),
  ]);
  clearTimeout(deadline);

  const addresses = answers.flatMap((answer) => (answer.status === 'fulfilled' ? answer.value : []));
  if (addresses.length > 0) return addresses;
  const codes = answers.flatMap((answer) => (answer.status === 'rejected' ? [codeOf(answer.reason)] : []));
  if (codes.includes('ECONNREFUSED')) return system();
  const code = codes.every((c) => c !== undefined && NO_SUCH_HOST.has(c)) ? 'ENOTFOUND' : 'EAI_AGAIN';
  throw Object.assign(new Error(`getaddrinfo ${code} ${hostname}`), { code, hostname, syscall: 'getaddrinfo' });
}
