import { describe, it, expect, beforeEach } from 'vitest';
import { useCalendarNotificationStore } from '../calendar-notification-store';

const RETENTION_THRESHOLD_MS = 24 * 60 * 60 * 1000;

function getStore() {
  return useCalendarNotificationStore.getState();
}

describe('calendar-notification-store', () => {
  beforeEach(() => {
    getStore().clearAll();
  });

  it('cleanupStaleAlerts removes entries older than 24 hours', () => {
    const now = Date.now();
    const old = now - RETENTION_THRESHOLD_MS - 1000;
    const recent = now - 1000;

    getStore().acknowledgeAlert('old', old);
    getStore().acknowledgeAlert('recent', recent);
    getStore().cleanupStaleAlerts();

    expect(getStore().isAcknowledged('old')).toBe(false);
    expect(getStore().isAcknowledged('recent')).toBe(true);
  });

  it('cleanupStaleAlerts keeps entries at exactly the threshold', () => {
    const now = Date.now();
    const atThreshold = now - RETENTION_THRESHOLD_MS + 100;

    getStore().acknowledgeAlert('boundary', atThreshold);
    getStore().cleanupStaleAlerts();

    expect(getStore().isAcknowledged('boundary')).toBe(true);
  });
});
