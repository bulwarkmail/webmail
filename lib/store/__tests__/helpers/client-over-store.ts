import { JMAPClient } from '@/lib/jmap/client';
import { setOfflineHooks, type OfflineHooks } from '@/lib/jmap/offline-hooks';
import { DEFAULT_SCOPE, type StoreArea } from '../../area';
import { AccountEngine } from '../../engine/account-engine';
import type { StoreSession } from '../../engine/transport';
import type { FakeJmap } from './fake-jmap';
import { openMemoryStore } from './node-adapter';

/** A real JMAPClient with no network, answered by a store that has synced `area` from `server`. */
export async function clientOverStore(server: FakeJmap, area: StoreArea, session: StoreSession, maxObjectsInGet: number): Promise<{ client: JMAPClient; engine: AccountEngine }> {
  const engine = new AccountEngine({
    account: 'a@fake.test',
    db: openMemoryStore(),
    session,
    transport: server,
    areas: [area],
    scope: DEFAULT_SCOPE,
    sleep: async () => {},
  });
  await engine.requestSync();
  engine.setOnline(false);
  const hooks: Partial<OfflineHooks> = {
    skipNetwork: () => true,
    answer: (_client, calls) => engine.answer(calls),
    record: () => {},
    noteNetwork: () => {},
  };
  setOfflineHooks(hooks as OfflineHooks);
  const client = JMAPClient.fromOfflineSession('https://fake.test', 'a@example.org', {
    ...session,
    capabilities: { ...session.capabilities, 'urn:ietf:params:jmap:core': { maxObjectsInGet } },
  });
  return { client, engine };
}
