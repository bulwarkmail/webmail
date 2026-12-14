import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { StateChange } from '@/lib/jmap/core/protocol';
import type { Email } from '@/lib/jmap/types';
import type { DemoData, DemoProfile } from './demo-data';

/** The fixtures, callbacks and blob store belonging to one demo login. */
export interface DemoHost {
  readonly api: IJMAPClient;
  readonly data: DemoData;
  readonly profile: DemoProfile;
  readonly blobStore: Map<string, Blob>;
  recalcMailboxCounts(): void;
  deriveHeaderFields(email: Email): void;
  emit(change: StateChange): void;
}

export abstract class DemoDomain {
  protected readonly data: DemoData;

  constructor(protected readonly host: DemoHost) {
    this.data = host.data;
  }

  protected get isPersonal(): boolean { return this.host.profile === 'personal'; }
}
