/**
 * How much of other servers' answers and of uploads this process holds in
 * memory at once.
 *
 * Some routes hold a whole body: a calendar feed that is checked before it is
 * passed on, a document on its way to the mail server. Each has a cap per
 * body, and a caller can ask many times at once. So each such route also
 * keeps a budget: the bytes held for one mailbox, the bytes held in all, and
 * where a request holds much, how many may run per mailbox. Bytes count as
 * they arrive, not by the cap, so a hundred small feeds cost what they weigh.
 *
 * A body that has been read is still held while a slow reader takes it. Its
 * bytes are given back when the answer has been sent (`respond`).
 *
 * Counted per process, since memory is.
 */

/** Answers up to this size are handed over at once and no longer counted. */
const UNCOUNTED_ANSWER_BYTES = 256 * 1024;
/** How long a reader may take over a larger answer before it is dropped. */
const SEND_TIMEOUT_MS = 5 * 60_000;
const SEND_CHUNK_BYTES = 256 * 1024;
/** What a refused caller is told to wait, in seconds. */
export const HELD_BODIES_RETRY_AFTER_S = 30;

/** A body would take the mailbox or the process over its budget. */
export class HeldBodiesFullError extends Error {
  constructor() {
    super('Too many large answers are being held at once');
    this.name = 'HeldBodiesFullError';
  }
}

export interface HeldBody {
  /** Count `bytes` more; false when they don't fit, and then nothing is added. */
  grow(bytes: number): boolean;
  /** Give everything back. May be called more than once. */
  release(): void;
  /** The body for an answer: the bytes count until it is sent, cancelled or too slow. */
  respond(body: ArrayBuffer | Uint8Array<ArrayBuffer>): BodyInit;
}

export interface HeldBodyLimits {
  /** Requests one mailbox may have running; no limit when left out. */
  runningPerOwner?: number;
  bytesPerOwner: number;
  bytesInAll: number;
}

export interface HeldBodyBudget {
  /** Start one request for `owner`, or null when it has as many running as it may. */
  take(owner: string): HeldBody | null;
  /** Bytes held right now. */
  held(): number;
}

export function createHeldBodyBudget(limits: () => HeldBodyLimits): HeldBodyBudget {
  const owners = new Map<string, { running: number; bytes: number }>();
  let total = 0;
  return {
    held: () => total,
    take(owner) {
      const max = limits();
      const share = owners.get(owner) ?? { running: 0, bytes: 0 };
      if (share.running >= (max.runningPerOwner ?? Infinity)) return null;
      share.running++;
      owners.set(owner, share);
      let mine = 0;
      let open = true;
      const release = () => {
        if (!open) return;
        open = false;
        share.running--;
        share.bytes -= mine;
        total -= mine;
        if (share.running === 0) owners.delete(owner);
      };
      return {
        grow(bytes) {
          if (!open || share.bytes + bytes > max.bytesPerOwner || total + bytes > max.bytesInAll) return false;
          mine += bytes;
          share.bytes += bytes;
          total += bytes;
          return true;
        },
        release,
        respond(body) {
          if (body.byteLength <= UNCOUNTED_ANSWER_BYTES) {
            release();
            return body;
          }
          return sentInPieces(body, release);
        },
      };
    },
  };
}

function sentInPieces(body: ArrayBuffer | Uint8Array<ArrayBuffer>, done: () => void): ReadableStream<Uint8Array> {
  let bytes: Uint8Array | null = body instanceof Uint8Array ? body : new Uint8Array(body);
  let offset = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = () => {
    clearTimeout(timer);
    bytes = null;
    done();
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      timer = setTimeout(() => {
        controller.error(new Error('The answer was not read in time'));
        finish();
      }, SEND_TIMEOUT_MS);
      (timer as { unref?: () => void }).unref?.();
    },
    pull(controller) {
      if (!bytes) return;
      controller.enqueue(bytes.subarray(offset, offset + SEND_CHUNK_BYTES));
      offset += SEND_CHUNK_BYTES;
      if (offset >= bytes.byteLength) {
        controller.close();
        finish();
      }
    },
    cancel: finish,
  }, { highWaterMark: 0 });
}

/** The mailbox a request's budget belongs to, whichever browser it came from. */
export function mailboxOwner(login: { serverUrl: string; username: string; accountName?: string }): string {
  return `${login.serverUrl}\n${login.accountName ?? login.username}`;
}
