import { expect, it, vi } from 'vitest';
import { isReportedAttachment, resolveDocument } from '@/lib/documents/resolve-document';
import { useAuthStore } from '@/stores/auth-store';

// Back after a reload by its ids: the name comes from the message, through the document's own login.
const part = (blobId: string, name: string | null) => ({ blobId, name, type: 'image/png', size: 3 });
const message = { id: 'm1', attachments: [part('b1', 'Agenda.pdf')], htmlBody: [part('b0', null), part('b2', 'Room.png')], textBody: [] };
const getEmailFields = vi.fn(async () => [message]);
const client = { getAccountId: () => 'own', getEmailFields };
useAuthStore.setState({ getClientForAccount: ((login: string) => (login === 'a' ? client : undefined)) as never });
const ref = { kind: 'attachment' as const, login: 'a', owner: 'shared', messageId: 'm1' };

it('finds an attachment, also a picture the server lists with the body', async () => {
  expect(await resolveDocument({ ...ref, id: 'b1' })).toMatchObject({ name: 'Agenda.pdf', owner: 'shared' });
  expect(await resolveDocument({ ...ref, id: 'b2' })).toMatchObject({ name: 'Room.png' });
  expect(getEmailFields).toHaveBeenCalledWith(['m1'], expect.any(Array), 'shared');
});

it('has nothing for a part that is gone, and never asks another login', async () => {
  expect(await resolveDocument({ ...ref, id: 'gone' })).toBeNull();
  await expect(resolveDocument({ ...ref, login: 'signed-out', id: 'b1' })).rejects.toThrow('not connected');
});

it('opens no editor for an attachment of a reported message, and says its links are off', async () => {
  getEmailFields.mockResolvedValue([{ ...message, keywords: { $phishing: true } } as never]);
  expect(await resolveDocument({ ...ref, id: 'b1' })).toBeNull();
  expect(await resolveDocument({ ...ref, id: 'b1', preview: true })).not.toBeNull();
  expect(await isReportedAttachment(client as never, { ...ref, id: 'b1' })).toBe(true);
  getEmailFields.mockResolvedValue([message]);
  expect(await isReportedAttachment(client as never, { ...ref, id: 'b1' })).toBe(false);
});
