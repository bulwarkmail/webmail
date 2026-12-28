// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createPublicKey, generateKeyPairSync, sign, X509Certificate, type KeyObject } from 'node:crypto';
import path from 'node:path';
import { validateMarkCertificate, type CertificateOptions } from '@/lib/bimi/certificate';
import { children, encoding, readNode } from '@/lib/bimi/der';
import { bimiRoots } from '@/lib/bimi/roots';

/**
 * Which evidence files are read, and how many signatures one may cost: the
 * files that authorities hand out in any order, and files with more
 * certificates, or other keys, than a mark certificate chain has. The work is
 * counted in calls, not measured in time.
 */

const dir = path.join(__dirname, 'fixtures', 'bimi');
const pem = (name: string) => readFileSync(path.join(dir, `${name}.pem`), 'utf8');
const NOW = Date.UTC(2026, 9, 29);
const root = new X509Certificate(pem('root'));
const base: CertificateOptions = { domains: ['brand.example'], selector: 'default', roots: [root], now: NOW };

// Just enough DER to issue certificates with a name and key of the test's choice.
const tlv = (tag: number, ...parts: Uint8Array[]): Buffer => {
  const body = Buffer.concat(parts);
  const length = body.length < 128 ? [body.length] : body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 255];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
};
const hex = (text: string) => Buffer.from(text, 'hex');
const VALIDITY = tlv(0x30, tlv(0x17, Buffer.from('250101000000Z')), tlv(0x17, Buffer.from('400101000000Z')));
const CA_TRUE = tlv(0x30, hex('0603551d13'), tlv(4, tlv(0x30, hex('0101ff'))));
const BIMI_PURPOSE = tlv(0x30, hex('0603551d25'), tlv(4, tlv(0x30, hex('06082b0601050507031f'))));
const SHA256_RSA = hex('300d06092a864886f70d01010b0500');
const SHA256_ECDSA = hex('300a06082a8648ce3d040302');
const nameOf = (text: string) => tlv(0x30, tlv(0x31, tlv(0x30, hex('0603550403'), tlv(0x0c, Buffer.from(text)))));

/** A name of about `bytes` bytes in many short parts. */
const longName = (bytes: number) => tlv(0x30, ...Array.from({ length: Math.round(bytes / 14) }, () => tlv(0x31, tlv(0x30, hex('0603550403'), tlv(0x0c, Buffer.from('abc'))))));
const crlPoints = (count: number, length = 30) => tlv(0x30, hex('0603551d1f'), tlv(4, tlv(0x30, ...Array.from({ length: count }, () =>
  tlv(0x30, tlv(0xa0, tlv(0xa0, tlv(0x86, Buffer.from('http://crl.example/'.padEnd(length, 'x'))))))))));
const unknownExtension = (bytes: number) => tlv(0x30, hex('06032a0304'), tlv(4, Buffer.alloc(bytes)));

interface Party { name: Uint8Array; publicKey: KeyObject; privateKey?: KeyObject }

let serial = 1;
function issue(subject: Party, issuer: Party, extensions: Uint8Array): string {
  const algorithm = issuer.privateKey!.asymmetricKeyType === 'rsa' ? SHA256_RSA : SHA256_ECDSA;
  const tbs = tlv(0x30, tlv(0xa0, hex('020102')), tlv(2, Buffer.from([1, serial++])), algorithm, issuer.name, VALIDITY, subject.name,
    subject.publicKey.export({ type: 'spki', format: 'der' }), tlv(0xa3, tlv(0x30, extensions)));
  const der = tlv(0x30, tbs, algorithm, tlv(3, Buffer.from([0]), sign('sha256', tbs, issuer.privateKey!)));
  return `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`;
}
const ecParty = (name: string, namedCurve = 'prime256v1'): Party => ({ name: nameOf(name), ...generateKeyPairSync('ec', { namedCurve }) });
const rsaParty = (name: string, modulusLength: number): Party => ({ name: nameOf(name), ...generateKeyPairSync('rsa', { modulusLength }) });

function orders<T>(items: T[]): T[][] {
  return items.length < 2 ? [items] : items.flatMap((item, i) => orders(items.filter((_, j) => j !== i)).map((rest) => [item, ...rest]));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('evidence files of real chains', () => {
  it('are accepted with one intermediate, with or without the root, in any order', async () => {
    for (const parts of [['leaf', 'intermediate'], ['leaf', 'intermediate', 'root']]) {
      for (const order of orders(parts)) {
        expect((await validateMarkCertificate(order.map(pem).join('\n'), base)).ok, order.join(', ')).toBe(true);
      }
    }
  });

  it('are accepted with two intermediates in any order', async () => {
    // The fixture root's name and key, certified by another root: a second intermediate.
    const der = new Uint8Array(root.raw);
    const [tbs] = children(der, readNode(der, 0));
    const second: Party = { name: encoding(der, children(der, tbs)[5]), publicKey: root.publicKey };
    for (const top of [ecParty('Top', 'secp384r1'), ecParty('Top', 'secp521r1'), rsaParty('Top', 4096)]) {
      const topPem = issue(top, top, CA_TRUE);
      const files = [pem('leaf'), pem('intermediate'), issue(second, top, CA_TRUE), topPem];
      for (const order of orders(files)) {
        expect((await validateMarkCertificate(order.join('\n'), { ...base, roots: [new X509Certificate(topPem)] })).ok).toBe(true);
      }
    }
  });

  it('are accepted when the file repeats a certificate', async () => {
    const file = [pem('leaf'), pem('leaf'), pem('intermediate'), pem('intermediate')].join('\n');
    expect((await validateMarkCertificate(file, base)).ok).toBe(true);
  });

  it('take one signature check per step', async () => {
    const verify = vi.spyOn(X509Certificate.prototype, 'verify');
    const options = { domains: ['cnn.com'], selector: 'default', roots: bimiRoots(), now: NOW };
    expect((await validateMarkCertificate(pem('cnn-vmc'), options)).ok).toBe(true);
    expect(verify.mock.calls.length).toBe(2);
  });
});

describe('evidence files that are no mark certificate chain', () => {
  it('are refused unread when they hold more certificates than a chain has', async () => {
    const verify = vi.spyOn(X509Certificate.prototype, 'verify');
    // None of these parses, so the answer shows that none was tried.
    const unreadable = '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n';
    expect(await validateMarkCertificate(unreadable.repeat(9), base)).toEqual({ ok: false, reason: 'too many certificates' });
    expect(await validateMarkCertificate(unreadable, base)).toEqual({ ok: false, reason: 'unparsable PEM' });
    const file = [pem('leaf'), ...Array.from({ length: 8 }, () => pem('intermediate'))].join('\n');
    expect(await validateMarkCertificate(file, base)).toEqual({ ok: false, reason: 'too many certificates' });
    expect(verify).not.toHaveBeenCalled();
  });

  it.each([
    ['a long name', { name: longName(4200) }],
    ['a long list of CRL addresses', { crl: crlPoints(3, 700) }],
    ['many CRL addresses', { crl: crlPoints(9) }],
    ['many extensions', { more: Array.from({ length: 64 }, () => unknownExtension(1)) }],
    ['a large extension that is no logo', { more: [unknownExtension(33_000)] }],
    ['a repeated list of CRL addresses', { crl: crlPoints(9), more: [crlPoints(1)] }],
    ['an extension it cannot make out', { more: [tlv(0x30, hex('0603551d1f'), tlv(0x24, tlv(4, hex('3000'))))] }],
  ])('are refused before node:crypto reads one with %s', async (_label, { name, crl, more = [] }: { name?: Uint8Array; crl?: Uint8Array; more?: Uint8Array[] }) => {
    const ca = { ...ecParty('CA'), ...(name ? { name } : {}) };
    const file = issue(ecParty('Brand'), ca, Buffer.concat([BIMI_PURPOSE, ...(crl ? [crl] : []), ...more]));
    const result = await validateMarkCertificate(file, base);
    expect(result.ok ? '' : result.reason).toMatch(/^(certificate too large|unparsable PEM)$/);
  });

  it('are read when every part is as large as it may be', async () => {
    const ca = { ...ecParty('CA'), name: longName(3900) };
    const large = tlv(0x30, hex('06082b0601050507010c'), tlv(4, Buffer.alloc(40_000)));
    const file = issue(ecParty('Brand'), ca, Buffer.concat([BIMI_PURPOSE, crlPoints(8, 200), large, unknownExtension(18_000)]));
    expect(await validateMarkCertificate(file, base)).toEqual({ ok: false, reason: 'chain does not reach a trusted root' });
  });

  it('are refused when a certificate has more after its end', async () => {
    const file = pem('leaf').replace(/-----[^-]+-----/g, '');
    const longer = Buffer.concat([Buffer.from(file, 'base64'), Buffer.from(pem('leaf'))]).toString('base64');
    const result = await validateMarkCertificate(`-----BEGIN CERTIFICATE-----\n${longer}\n-----END CERTIFICATE-----\n${pem('intermediate')}`, base);
    expect(result).toEqual({ ok: false, reason: 'unparsable PEM' });
  });

  it('cost a bounded number of signature checks when all certificates share a name', async () => {
    const parties = Array.from({ length: 8 }, () => ecParty('Same'));
    const chain = parties.slice(0, 7).map((party, i) => issue(party, parties[i + 1], i === 0 ? BIMI_PURPOSE : CA_TRUE));
    const last = issue(parties[7], parties[7], CA_TRUE);
    const verify = vi.spyOn(X509Certificate.prototype, 'verify');
    const result = await validateMarkCertificate([last, ...chain.reverse()].join(''), base);
    expect(result).toEqual({ ok: false, reason: 'chain does not reach a trusted root' });
    expect(verify.mock.calls.length).toBeGreaterThan(0);
    expect(verify.mock.calls.length).toBeLessThanOrEqual(16);
  });

  it.each([
    ['another curve', () => ecParty('CA', 'brainpoolP512r1')],
    ['a short RSA key', () => rsaParty('CA', 1024)],
    ['a long RSA key', () => rsaParty('CA', 5120)],
    ['a large RSA exponent', () => {
      const party = rsaParty('CA', 2048);
      const jwk = { ...party.publicKey.export({ format: 'jwk' }), e: Buffer.from('010000000000000001', 'hex').toString('base64url') };
      return { ...party, publicKey: createPublicKey({ key: jwk, format: 'jwk' }) };
    }],
  ])('cost no signature check for a CA with %s', async (_label, make) => {
    const ca = make();
    const file = issue(ecParty('Brand'), ca, BIMI_PURPOSE) + issue(ca, ca, CA_TRUE);
    const verify = vi.spyOn(X509Certificate.prototype, 'verify');
    expect(await validateMarkCertificate(file, base)).toEqual({ ok: false, reason: 'chain does not reach a trusted root' });
    expect(verify).not.toHaveBeenCalled();
  });
});
