import { joinBytes } from '@/lib/bytes';

/**
 * The engine's way to the real JMAP server. Bulk sync runs in the worker with
 * its own fetch, so large JSON isn't parsed on the main thread. Auth stays
 * with the page: it hands over the header and refreshes it on request.
 */

export type MethodCall = [string, Record<string, unknown>, string];
// Shaped like the server's answer (any per method, as the callers read it).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type MethodResponse = [string, any, string];

export interface JmapResponse {
  methodResponses: MethodResponse[];
  sessionState?: string;
}

/** The parts of a JMAP session the engine uses. */
export interface StoreSession {
  apiUrl: string;
  downloadUrl: string;
  uploadUrl: string;
  primaryAccounts: Record<string, string>;
  accounts: Record<string, { name?: string; isPersonal?: boolean; accountCapabilities?: Record<string, unknown> }>;
  capabilities: Record<string, unknown>;
  /** The server repeats it in every answer (`sessionState`): another one there means this session is out of date. */
  state?: string;
}

export type TransportFailure = 'network' | 'auth' | 'rate' | 'http';

export class TransportError extends Error {
  constructor(
    readonly kind: TransportFailure,
    message: string,
    readonly status?: number,
    /** The `type` of an RFC 7807 problem body, when there was one. */
    readonly problem?: string,
    readonly retryAfterMs?: number,
    /** The connection worked and this transfer broke or stalled: it says little about the next one. */
    readonly interrupted?: boolean,
  ) {
    super(message);
    this.name = 'TransportError';
  }
}

export interface JmapTransport {
  request(calls: MethodCall[], using: string[]): Promise<JmapResponse>;
  download(jmap: string, blobId: string, type: string, name: string): Promise<Uint8Array>;
  /**
   * The same, piece by piece, so a large file isn't held in memory. An error
   * thrown by `sink` ends the download and comes out as it is.
   */
  downloadStream?(jmap: string, blobId: string, type: string, name: string, sink: (part: Uint8Array) => void): Promise<void>;
  upload(jmap: string, data: Uint8Array, type: string): Promise<{ blobId: string; type: string; size: number }>;
  /** Ends what's running, now and for good. The engine calls this when it closes. */
  abort?(): void;
}

export interface FetchTransportOptions {
  session(): StoreSession;
  /** The current Authorization header value, or null when the page has none yet. */
  auth(): string | null;
  /** Asks the page for a fresh header; resolves null when it can't get one. */
  refreshAuth(): Promise<string | null>;
  fetch?: typeof fetch;
}

const REQUEST_TIMEOUT_MS = 120_000;
/** A download may take as long as it takes, as long as bytes keep coming. */
const DOWNLOAD_IDLE_MS = 60_000;
/** The longest a busy server is left alone, whatever it asks for. */
const RETRY_AFTER_MAX_MS = 5 * 60_000;

function fillTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => (key in values ? encodeURIComponent(values[key]) : whole));
}

/** One transfer's way to be stopped: by its time limit, or by the transport closing. */
interface Transfer {
  signal: AbortSignal;
  /** Bytes came: for a download, the time limit starts over. */
  alive(): void;
  /** Whether the time limit ended it. */
  timedOut(): boolean;
  done(): void;
}

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export class FetchTransport implements JmapTransport {
  private readonly running = new Set<AbortController>();
  private aborted = false;

  constructor(private readonly options: FetchTransportOptions) {}

  abort(): void {
    this.aborted = true;
    for (const controller of this.running) controller.abort();
  }

  private transfer(ms: number, idle: boolean): Transfer {
    const controller = new AbortController();
    this.running.add(controller);
    let timedOut = false;
    const arm = () => setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, ms);
    let timer = arm();
    if (this.aborted) controller.abort();
    return {
      signal: controller.signal,
      alive: () => {
        if (!idle) return;
        clearTimeout(timer);
        timer = arm();
      },
      timedOut: () => timedOut,
      done: () => {
        clearTimeout(timer);
        this.running.delete(controller);
      },
    };
  }

  private async fetchWithAuth(url: string, init: RequestInit, transfer: Transfer): Promise<Response> {
    const doFetch = this.options.fetch ?? fetch;
    const send = async (header: string | null): Promise<Response> => {
      if (!header) throw new TransportError('auth', 'No credentials yet');
      if (this.aborted) throw new TransportError('network', 'The store is closing');
      try {
        // The browser's cache isn't encrypted, and a download may stay in it for a year.
        return await doFetch(url, { ...init, cache: 'no-store', signal: transfer.signal, headers: { ...init.headers, Authorization: header } });
      } catch (error) {
        throw new TransportError('network', messageOf(error, 'Network failure'), undefined, undefined, undefined, transfer.timedOut());
      }
    };
    // Without one, the page may have a new one: a login whose password was refused has none until the next sign-in.
    let response = await send(this.options.auth() ?? await this.options.refreshAuth());
    if (response.status === 401) {
      response = await send(await this.options.refreshAuth());
      if (response.status === 401) throw new TransportError('auth', 'The server refused the credentials', 401);
    }
    if (response.status === 429 || response.status === 503) {
      const seconds = Number(response.headers.get('Retry-After'));
      throw new TransportError('rate', `Server busy (${response.status})`, response.status, undefined, Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, RETRY_AFTER_MAX_MS) : undefined);
    }
    return response;
  }

  /** A JSON body. A connection dropping halfway is a network failure, not a bad answer. */
  private async readJson<T>(response: Response): Promise<T> {
    try {
      return await response.json() as T;
    } catch (error) {
      if (error instanceof SyntaxError) throw new TransportError('http', 'The server sent something that is not JSON', response.status);
      throw new TransportError('network', messageOf(error, 'The response broke off'), undefined, undefined, undefined, true);
    }
  }

  async request(calls: MethodCall[], using: string[]): Promise<JmapResponse> {
    const transfer = this.transfer(REQUEST_TIMEOUT_MS, false);
    try {
      const response = await this.fetchWithAuth(this.options.session().apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ using, methodCalls: calls }),
      }, transfer);
      if (!response.ok) {
        let problem: string | undefined;
        try {
          problem = (await response.json() as { type?: string }).type;
        } catch {
          // Not a problem document.
        }
        throw new TransportError('http', `JMAP request failed: ${response.status}`, response.status, problem);
      }
      return await this.readJson<JmapResponse>(response);
    } finally {
      transfer.done();
    }
  }

  async downloadStream(jmap: string, blobId: string, type: string, name: string, sink: (part: Uint8Array) => void): Promise<void> {
    const url = fillTemplate(this.options.session().downloadUrl, { accountId: jmap, blobId, type, name });
    const transfer = this.transfer(DOWNLOAD_IDLE_MS, true);
    try {
      const response = await this.fetchWithAuth(url, { method: 'GET' }, transfer);
      if (!response.ok) throw new TransportError('http', `Download failed: ${response.status}`, response.status);
      if (!response.body) return;
      const reader = response.body.getReader();
      try {
        for (;;) {
          let read: Awaited<ReturnType<typeof reader.read>>;
          try {
            read = await reader.read();
          } catch (error) {
            throw new TransportError('network', messageOf(error, 'The download broke off'), undefined, undefined, undefined, !this.aborted);
          }
          if (read.done) return;
          transfer.alive();
          sink(read.value);
        }
      } finally {
        void reader.cancel().catch(() => {});
      }
    } finally {
      transfer.done();
    }
  }

  async download(jmap: string, blobId: string, type: string, name: string): Promise<Uint8Array> {
    const parts: Uint8Array[] = [];
    await this.downloadStream(jmap, blobId, type, name, (part) => { parts.push(part); });
    return joinBytes(parts);
  }

  async upload(jmap: string, data: Uint8Array, type: string): Promise<{ blobId: string; type: string; size: number }> {
    const url = fillTemplate(this.options.session().uploadUrl, { accountId: jmap });
    const transfer = this.transfer(REQUEST_TIMEOUT_MS, false);
    try {
      const response = await this.fetchWithAuth(url, {
        method: 'POST',
        headers: { 'Content-Type': type || 'application/octet-stream' },
        body: data as BodyInit,
      }, transfer);
      if (!response.ok) throw new TransportError('http', `Upload failed: ${response.status}`, response.status);
      return await this.readJson<{ blobId: string; type: string; size: number }>(response);
    } finally {
      transfer.done();
    }
  }
}

/** Finds the response to one call. Throws if the server answered it with an error. */
export function responseFor(response: JmapResponse, callId: string): MethodResponse {
  const found = response.methodResponses.find(([name, , id]) => id === callId && name !== 'error');
  if (found) return found;
  const failed = response.methodResponses.find(([, , id]) => id === callId);
  if (failed) throw new JmapMethodError(String(failed[1]?.type ?? 'serverFail'), failed[1]?.description);
  throw new JmapMethodError('serverFail', `No response for call ${callId}`);
}

/** The server answered a call with a method-level error. */
export class JmapMethodError extends Error {
  constructor(readonly type: string, description?: string) {
    super(description ? `${type}: ${description}` : type);
    this.name = 'JmapMethodError';
  }
}
