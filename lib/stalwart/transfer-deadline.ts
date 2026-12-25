/**
 * Deadlines for a file on its way between the mail server and this one.
 *
 * One deadline over the whole exchange fits an API call, not a file: a large
 * document on a slow link would be cut off half-way. So a transfer is watched
 * for pauses instead: the answer has to start within `idleMs` of the last
 * byte sent, and each further piece has to arrive within `idleMs` of being
 * asked for. Time the receiving side takes to read doesn't count. `totalMs`
 * ends a server that keeps sending a byte now and then.
 */
export interface TransferLimits {
  idleMs: number;
  totalMs: number;
}

/** Slowest link a document held in memory is sent over before the upload is given up, in bytes per second. */
const SLOWEST_UPLOAD = 128 * 1024;

/** The deadline for a body of `bytes` sent in one piece, where no pause can be seen. */
export function uploadDeadline(bytes: number): AbortSignal {
  return AbortSignal.timeout(30_000 + Math.ceil((bytes / SLOWEST_UPLOAD) * 1000));
}

export interface TransferWatch {
  signal: AbortSignal;
  /** A body to send: each piece that is taken starts the wait for the answer again. */
  upload(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array>;
  /** The answer has started: from here on its body is watched. */
  answered(response: Response): Response;
  /** No answer came. */
  stop(): void;
}

export function watchTransfer(limits: TransferLimits, callerSignal?: AbortSignal | null): TransferWatch {
  const controller = new AbortController();
  const expire = () => controller.abort(new DOMException('The transfer stalled', 'TimeoutError'));
  const later = (ms: number) => {
    const timer = setTimeout(expire, ms);
    (timer as { unref?: () => void }).unref?.();
    return timer;
  };
  const total = later(limits.totalMs);
  let idle: ReturnType<typeof setTimeout> | undefined = later(limits.idleMs);
  let answering = false;
  let stopped = false;
  const wait = () => {
    clearTimeout(idle);
    if (!stopped) idle = later(limits.idleMs);
  };
  /** A server may answer before it has the whole upload; then only its answer is watched. */
  const waitForAnswer = () => { if (!answering) wait(); };
  const pause = () => clearTimeout(idle);
  const stop = () => {
    stopped = true;
    pause();
    clearTimeout(total);
  };

  /** `body`, with the idle clock running while a piece of it is awaited. */
  const watched = (body: ReadableStream<Uint8Array>, before: () => void, after: () => void, atEnd: () => void): ReadableStream<Uint8Array> => {
    const reader = body.getReader();
    return new ReadableStream<Uint8Array>({
      async pull(out) {
        before();
        try {
          const { done, value } = await reader.read();
          if (done) {
            atEnd();
            out.close();
          } else {
            after();
            out.enqueue(value);
          }
        } catch (error) {
          stop();
          out.error(error);
        }
      },
      cancel(reason) {
        stop();
        return reader.cancel(reason);
      },
    }, { highWaterMark: 0 });
  };

  return {
    signal: callerSignal ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal,
    upload: (body) => watched(body, waitForAnswer, waitForAnswer, waitForAnswer),
    answered(response) {
      answering = true;
      pause();
      if (!response.body) {
        stop();
        return response;
      }
      return new Response(watched(response.body as ReadableStream<Uint8Array>, wait, pause, stop), {
        status: response.status, statusText: response.statusText, headers: new Headers([...response.headers]),
      });
    },
    stop,
  };
}
