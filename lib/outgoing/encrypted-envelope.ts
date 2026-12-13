/**
 * Recognize the encrypted containers emitted by the bundled plugin family.
 * This catches accidental plaintext and signing-only sends. The provider
 * remains responsible for encryption and recipient key selection.
 */
export function hasEncryptedEnvelope(head: string, body: Uint8Array): boolean {
  const fields = head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/);
  const types = fields.filter(line => /^content-type:/i.test(line));
  if (types.length !== 1) return false;
  const type = types[0].slice(13).trim();
  const decoder = new TextDecoder();
  const start = decoder.decode(body.subarray(0, 2048));
  if (/^application\/(?:x-)?pkcs7-mime\s*;/i.test(type)) {
    if (!/;\s*smime-type\s*=\s*"?(?:auth)?enveloped-data"?(?:\s*;|\s*$)/i.test(type)) return false;
    if (!fields.some(line => /^content-transfer-encoding:\s*base64\s*$/i.test(line))) return false;
    // DER ContentInfo SEQUENCE, followed by id-envelopedData (RFC 5652).
    const prefix = start.replace(/\s/g, '').slice(0, 32);
    if (!/^[a-z0-9+/]{32}$/i.test(prefix)) return false;
    const der = atob(prefix);
    const length = der.charCodeAt(1);
    const offset = length < 128 ? 2 : 2 + (length & 127);
    if (der.charCodeAt(0) !== 48 || offset > 6) return false;
    return /;\s*smime-type\s*=\s*"?auth/i.test(type)
      ? der.startsWith('\x06\x0b\x2a\x86\x48\x86\xf7\x0d\x01\x09\x10\x01\x17\xa0', offset)
      : der.startsWith('\x06\x09\x2a\x86\x48\x86\xf7\x0d\x01\x07\x03\xa0', offset);
  }
  if (!/^multipart\/encrypted\s*;/i.test(type) ||
      !/;\s*protocol\s*=\s*"?application\/pgp-encrypted"?(?:\s*;|\s*$)/i.test(type)) return false;
  const parameter = /;\s*boundary\s*=\s*(?:"([^"]{1,70})"|([^\s;"]{1,70}))(?:\s*;|\s*$)/i.exec(type);
  const boundary = parameter?.[1] ?? parameter?.[2];
  if (!boundary) return false;
  const parts = start.replace(/\r\n/g, '\n').split('--' + boundary + '\n');
  if (parts.length !== 3 || !/^Content-Type: application\/pgp-encrypted\n/i.test(parts[1]) ||
      !parts[1].trimEnd().endsWith('\n\nVersion: 1') ||
      !/^Content-Type: application\/octet-stream[;\n]/i.test(parts[2]) ||
      !parts[2].includes('\n\n-----BEGIN PGP MESSAGE-----\n')) return false;
  const end = decoder.decode(body.subarray(-512)).replace(/\r\n/g, '\n').trimEnd();
  return end.endsWith('--' + boundary + '--') &&
    end.slice(0, -(boundary.length + 4)).trimEnd().endsWith('-----END PGP MESSAGE-----');
}
