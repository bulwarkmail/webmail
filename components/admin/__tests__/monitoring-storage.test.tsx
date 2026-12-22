import { describe, expect, it } from 'vitest';
import { createTranslator } from 'use-intl/core';
import en from '@/locales/en/common.json';
import { storageSummary, type Translate } from '@/app/(main)/admin/_pages/monitoring';

const t = createTranslator({ locale: 'en', messages: en, namespace: 'admin.monitoring' }) as unknown as Translate;

describe('storageSummary (Monitoring, health checks)', () => {
  it('names local files for a single instance', () => {
    expect(storageSummary({ mode: 'local', location: 'local files', instances: 1 }, t)).toEqual({ value: 'Local files on this server' });
  });

  it('names the shared store and how many instances checked in', () => {
    expect(storageSummary({ mode: 'redis', location: 'redis://valkey:6379/0', instances: 3 }, t)).toEqual({
      value: 'Shared store, 3 instances checked in during the last minute',
      description: 'redis://valkey:6379/0',
    });
    expect(storageSummary({ mode: 'redis', location: 'redis://v:6379/0', instances: 1 }, t).value).toBe('Shared store, 1 instance checked in during the last minute');
  });

  it('says when the store is unreachable', () => {
    expect(storageSummary({ mode: 'redis', location: 'redis://v:6379/0', instances: null }, t).value).toBe('Shared store, store unreachable');
  });

  it('shows a dash until the instances answer', () => {
    expect(storageSummary(null, t)).toEqual({ value: '-' });
  });
});
