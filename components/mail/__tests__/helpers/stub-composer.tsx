import React, { useEffect, useRef, useState } from 'react';
import { registerComposeFlush } from '@/lib/compose-flush-registry';

// Stands in for the composer: `vi.mock('@/components/email/email-composer', () => import('./helpers/stub-composer'))`.
// It has a subject and a send button, and saves its state on close when the subject changed.

/** The message the open composer answers. */
export const seen = { sourceEmailId: undefined as string | undefined };

export function EmailComposer({ initialData, onSaveState, onSend, sourceEmailId }: {
  initialData?: { subject?: string; mode?: string } | null;
  onSaveState: (data: { subject: string; mode?: string }) => void;
  onSend: (data: { to: string[]; cc: string[]; bcc: string[]; subject: string; body: string }) => Promise<unknown>;
  sourceEmailId?: string;
}) {
  seen.sourceEmailId = sourceEmailId;
  useEffect(() => registerComposeFlush(async () => {}), []);
  const [subject, setSubject] = useState(initialData?.subject ?? '');
  const initial = useRef(subject);
  const latest = useRef(subject);
  latest.current = subject;
  useEffect(() => () => {
    if (latest.current !== initial.current) onSaveState({ subject: latest.current, mode: initialData?.mode });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <>
      <input aria-label="stub subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
      <button onClick={() => void onSend({ to: ['a@example.org'], cc: [], bcc: [], subject, body: 'x' })}>stub send</button>
    </>
  );
}
