/** The store's worker with nothing in it: what it does for this tab, and its side of the channel. */

import { FakeChannel } from './fake-channel';

export class FakeWorker {
  static all: FakeWorker[] = [];
  /** What the worker found on OPFS: no database under this name. */
  static created = false;
  onmessage: ((event: MessageEvent) => void) | null = null;
  posted: Array<Record<string, unknown>> = [];
  constructor() {
    FakeWorker.all.push(this);
  }
  postMessage(message: Record<string, unknown>): void {
    this.posted.push(message);
    if (message.kind === 'open') queueMicrotask(() => this.onmessage?.({ data: { kind: 'result', id: message.id, result: { created: FakeWorker.created } } } as MessageEvent));
    if (message.kind === 'prune-files') queueMicrotask(() => this.onmessage?.({ data: { kind: 'result', id: message.id } } as MessageEvent));
  }
  terminate(): void {}
}

export interface StoreCall {
  method: string;
  params: { name?: string; account?: string };
}

/** An empty store that answers on the channel; `heard` gets each call. */
export function ownerOnChannel(heard: (call: StoreCall) => void = () => {}): void {
  const owner = new FakeChannel('bulwark-store-rpc');
  owner.onmessage = (event) => {
    const message = event.data as StoreCall & { kind: string; id: string; from: string };
    if (message.kind === 'who-owns') owner.postMessage({ kind: 'owner-changed', owner: 'worker' });
    if (message.kind !== 'rpc') return;
    heard({ method: message.method, params: message.params });
    const name = message.params?.name ?? '';
    const result = name === 'outbox.read' ? { patches: 0, entries: [], conflicts: [] }
      : name.endsWith('.conflicts') ? []
        : name.endsWith('.pending') ? 0
          : name === 'store.usage' ? { bytes: 0, parts: [] }
            : null;
    owner.postMessage({ kind: 'reply', id: message.id, to: message.from, result });
  };
  owner.postMessage({ kind: 'owner-changed', owner: 'worker' });
}
