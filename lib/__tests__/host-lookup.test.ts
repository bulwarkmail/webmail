// @vitest-environment node
import { createSocket, type Socket } from 'node:dgram';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DisallowedUrlError, fetchPublicUrl, isPublicHttpUrl } from '@/lib/security/url-guard';
import { lookupHost } from '@/lib/security/host-lookup';

/**
 * How a host named by a mail or a user is looked up: by asking the name
 * server directly. The system's lookup, which the mail server's own name
 * waits for as well, is left out except for the names only it knows.
 */

const systemLookup = vi.fn();
let nameServer = '';
let hosts = '';
vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dns/promises')>();
  const lookup = (...args: unknown[]) => systemLookup(...args);
  class Resolver extends actual.Resolver {
    constructor(options?: ConstructorParameters<typeof actual.Resolver>[0]) {
      super(options);
      this.setServers([nameServer]);
    }
  }
  return { ...actual, lookup, Resolver, default: { ...actual, lookup, Resolver } };
});
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const readFile = (file: unknown, ...rest: unknown[]) => (/hosts$/.test(String(file))
    ? Promise.resolve(hosts)
    : (actual.readFile as (...args: unknown[]) => Promise<unknown>)(file, ...rest));
  return { ...actual, readFile, default: { ...actual, readFile } };
});

const A = 1;
const AAAA = 28;
/** Per question the addresses, a DNS error code, or null for no answer at all. */
let zone: (name: string, type: number) => Buffer[] | number | null;
let asked: string[] = [];
let socket: Socket;
let address = '';

beforeAll(async () => {
  socket = createSocket('udp4');
  socket.on('message', (query, from) => {
    const labels: string[] = [];
    let at = 12;
    while (query[at]) {
      labels.push(query.toString('latin1', at + 1, at + 1 + query[at]));
      at += query[at] + 1;
    }
    const type = query.readUInt16BE(at + 1);
    const name = labels.join('.').toLowerCase();
    asked.push(name);
    const result = zone(name, type);
    if (result === null) return;
    const records = typeof result === 'number' ? [] : result;
    const header = Buffer.alloc(12);
    query.copy(header, 0, 0, 2);
    header.writeUInt16BE(0x8180 | (typeof result === 'number' ? result : 0), 2);
    header.writeUInt16BE(1, 4);
    header.writeUInt16BE(records.length, 6);
    const answers = records.map((data) => {
      const record = Buffer.alloc(12);
      record.writeUInt16BE(0xc00c, 0);
      record.writeUInt16BE(type, 2);
      record.writeUInt16BE(1, 4);
      record.writeUInt32BE(1, 6);
      record.writeUInt16BE(data.length, 10);
      return Buffer.concat([record, data]);
    });
    socket.send(Buffer.concat([header, query.subarray(12, at + 5), ...answers]), from.port, from.address);
  });
  await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', resolve));
  address = `127.0.0.1:${socket.address().port}`;
});
afterAll(() => new Promise<void>((resolve) => socket.close(() => resolve())));

const v4 = Buffer.from([93, 184, 216, 34]);
const v6 = Buffer.from('26062800022000010248189325c81946', 'hex');
const both = (_name: string, type: number) => (type === A ? [v4] : type === AAAA ? [v6] : []);

beforeEach(() => {
  systemLookup.mockReset().mockResolvedValue([{ address: '198.51.100.7', family: 4 }]);
  nameServer = address;
  hosts = '127.0.0.1 localhost\n';
  zone = both;
  asked = [];
});

describe('the addresses of a host', () => {
  it('are those of both families, or of the one asked for', async () => {
    const four = { address: '93.184.216.34', family: 4 };
    const six = { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 };
    expect(await lookupHost('logo.example')).toEqual([four, six]);
    expect(await lookupHost('logo.example', { family: 4 })).toEqual([four]);
    expect(await lookupHost('logo.example', { family: 6 })).toEqual([six]);
    expect(systemLookup).not.toHaveBeenCalled();
  });

  it('are found when it has only one family', async () => {
    zone = (_name, type) => (type === A ? [v4] : []);
    expect(await lookupHost('logo.example')).toHaveLength(1);
  });

  it('are refused when one of them is internal', async () => {
    zone = (_name, type) => (type === A ? [v4, Buffer.from([10, 0, 0, 5])] : []);
    expect(await isPublicHttpUrl('https://logo.example')).toBe(false);
    await expect(fetchPublicUrl('https://logo.example/x')).rejects.toBeInstanceOf(DisallowedUrlError);
  });
});

describe('the system lookup', () => {
  it('is not kept waiting by hosts whose name servers stay silent', async () => {
    zone = (name, type) => (name.startsWith('silent') ? null : both(name, type));
    const waiting = Array.from({ length: 20 }, (_, i) => lookupHost(`silent-${i}.example`).then(() => 'found', (error) => error.code));
    await vi.waitFor(() => expect(new Set(asked).size).toBe(20));
    expect(await lookupHost('logo.example')).toHaveLength(2);
    expect(await Promise.all(waiting)).toEqual(Array(20).fill('EAI_AGAIN'));
    expect(systemLookup).not.toHaveBeenCalled();
  }, 15_000);

  it('is not asked again for a name the name server refuses or does not have', async () => {
    zone = () => 3;
    await expect(lookupHost('none.example')).rejects.toMatchObject({ code: 'ENOTFOUND' });
    zone = () => [];
    await expect(lookupHost('none.example')).rejects.toMatchObject({ code: 'ENOTFOUND' });
    for (const failure of [2, 5]) {
      zone = () => failure;
      await expect(lookupHost('none.example')).rejects.toMatchObject({ code: 'EAI_AGAIN' });
    }
    expect(systemLookup).not.toHaveBeenCalled();
  });

  it('answers for a name in the hosts file', async () => {
    hosts = '# own hosts\r\n198.51.100.7\tother.example Pictures.Example # office\r\n';
    expect(await lookupHost('pictures.example')).toEqual([{ address: '198.51.100.7', family: 4 }]);
    expect(await lookupHost('office')).toHaveLength(2);
    expect(systemLookup).toHaveBeenCalledTimes(1);
  });

  it('answers when no name server can be reached directly', async () => {
    const closed = createSocket('udp4');
    await new Promise<void>((resolve) => closed.bind(0, '127.0.0.1', resolve));
    nameServer = `127.0.0.1:${closed.address().port}`;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    expect(await lookupHost('logo.example')).toEqual([{ address: '198.51.100.7', family: 4 }]);
  }, 15_000);
});
