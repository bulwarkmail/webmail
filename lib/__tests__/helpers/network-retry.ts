import { afterAll, beforeAll } from 'vitest';
import { SessionConnection } from '@/lib/jmap/core/session';

/** A dropped connection is retried after a pause: in this file's tests, at once. */
export function skipNetworkRetryPause(): void {
  const pause = SessionConnection.NETWORK_RETRY_DELAY_MS;
  beforeAll(() => { SessionConnection.NETWORK_RETRY_DELAY_MS = 0; });
  afterAll(() => { SessionConnection.NETWORK_RETRY_DELAY_MS = pause; });
}
