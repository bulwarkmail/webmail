import { describe, expect, it, vi } from 'vitest';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import { DemoJMAPClient } from '@/lib/demo/demo-client';
import { JMAPClient, clientHostOf } from '../client';
import { MailboxSteps } from '../mailboxes';

describe('the flat client API', () => {
  it('installs each method implemented by the double on both clients', () => {
    const double = makeClientDouble({ getEmailChanges: vi.fn(), getEmailAttachments: vi.fn(), parseEmailBlob: vi.fn() });
    for (const key of Object.keys(double)) {
      expect(Reflect.get(JMAPClient.prototype, key), key).toBeTypeOf('function');
      expect(Reflect.get(DemoJMAPClient.prototype, key), key).toBeTypeOf('function');
    }
    for (const name of ['fetchMailboxTree', 'calendarUsing', 'getSubmissionAccountId', 'hiddenFolders']) {
      expect(name in JMAPClient.prototype, name).toBe(false);
    }
    expect(Object.keys(JMAPClient.prototype)).toEqual([]);
  });

  it('uses the live domain instance belonging to the receiver', () => {
    const first = new JMAPClient('https://mail.example', 'first', '');
    const second = new JMAPClient('https://mail.example', 'second', '');
    clientHostOf(first).hideFolders('shared', ['notes']);
    const spy = vi.spyOn(MailboxSteps.prototype, 'hiddenMailboxIds');
    try {
      expect(first.hiddenMailboxIds('shared')).toEqual(['notes']);
      expect(second.hiddenMailboxIds('shared')).toEqual([]);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });
});
