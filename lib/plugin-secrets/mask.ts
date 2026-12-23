/**
 * Keeps a stored credential out of what a service sends back. A plugin that
 * uses one is never told it, but a service may repeat the headers it got, in
 * a debug page or an error. Each byte of the credential becomes an asterisk,
 * so lengths, JSON and downloads stay whole.
 *
 * It finds the credential as it is, and as it is written in Basic
 * authentication, JSON and addresses. A service that sends it in some other
 * form, such as a hash or half of it, is beyond this.
 */

/** A shorter one turns up in ordinary text by chance. */
const MIN_SECRET_LENGTH = 8;
const ASTERISK = 0x2a;

function needlesOf(secret: string | undefined, username: string | undefined): Buffer[] {
  if (!secret || secret.length < MIN_SECRET_LENGTH) return [];
  const forms = new Set([
    secret,
    encodeURIComponent(secret),
    JSON.stringify(secret).slice(1, -1),
    Buffer.from(`${username ?? ''}:${secret}`, 'utf8').toString('base64'),
  ]);
  return [...forms].map((form) => Buffer.from(form, 'utf8'));
}

/** How many of `data`'s last bytes could be the start of a needle that goes on in the next chunk. */
function openEnd(data: Buffer, needles: readonly Buffer[]): number {
  let longest = 0;
  for (const needle of needles) {
    for (let n = Math.min(needle.length - 1, data.length); n > longest; n--) {
      if (data[data.length - n] === needle[0] && data.subarray(data.length - n).equals(needle.subarray(0, n))) longest = n;
    }
  }
  return longest;
}

export interface SecretMask {
  /** Whether the text has the credential in it. */
  isIn(text: string): boolean;
  text(text: string): string;
  /** For a body on its way through; only bytes that may be part of the credential wait for the next chunk. */
  stream(): TransformStream<Uint8Array, Uint8Array>;
}

/** Null when there is nothing to look for. */
export function maskFor(secret: string | undefined, username: string | undefined): SecretMask | null {
  const needles = needlesOf(secret, username);
  if (needles.length === 0) return null;

  const mask = (data: Buffer): Buffer => {
    let out = data;
    for (const needle of needles) {
      for (let at = out.indexOf(needle); at >= 0; at = out.indexOf(needle, at + needle.length)) {
        if (out === data) out = Buffer.from(data);
        out.fill(ASTERISK, at, at + needle.length);
      }
    }
    return out;
  };

  return {
    isIn: (text) => needles.some((needle) => text.includes(needle.toString('utf8'))),
    text: (text) => mask(Buffer.from(text, 'utf8')).toString('utf8'),
    stream: () => {
      let held: Buffer = Buffer.alloc(0);
      return new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
          const data = mask(held.length > 0 ? Buffer.concat([held, bytes]) : bytes);
          const keep = openEnd(data, needles);
          held = Buffer.from(data.subarray(data.length - keep));
          if (data.length > keep) controller.enqueue(data.subarray(0, data.length - keep));
        },
        flush(controller) {
          if (held.length > 0) controller.enqueue(held);
        },
      });
    },
  };
}
