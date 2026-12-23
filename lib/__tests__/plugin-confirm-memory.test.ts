/** An answer to a send check's question counts again only for the message it was given for. */
import { afterEach, describe, expect, it } from 'vitest';
import { answerNoter, rememberConfirms, takeAnswer, type ConfirmMemory } from '../plugin-sandbox/confirm-memory';

const QUESTION = { pluginId: 'checks', kind: 'confirm', title: 'No subject', message: 'Send anyway?' };

const open: ConfirmMemory[] = [];
const startSend = () => {
  const memory = rememberConfirms();
  open.push(memory);
  return memory;
};
afterEach(() => { for (const memory of open.splice(0)) memory.end(); });

describe('the answer to a send check\'s question', () => {
  it('is used again once, in the second check of its message', () => {
    const send = startSend();
    answerNoter(QUESTION)(true);
    expect(takeAnswer(QUESTION)).toBeNull();
    send.replay();
    expect(takeAnswer(QUESTION)).toEqual({ answer: true });
    expect(takeAnswer(QUESTION)).toBeNull();
  });

  it('doesn\'t answer the same question about another message being sent', () => {
    const first = startSend();
    answerNoter(QUESTION)(true);
    const second = startSend();
    first.replay();
    expect(takeAnswer(QUESTION)).toBeNull();
    second.end();
    expect(takeAnswer(QUESTION)).toEqual({ answer: true });
  });

  it('isn\'t kept for a message whose sending began while the question was open', () => {
    const first = startSend();
    const note = answerNoter(QUESTION);
    const second = startSend();
    note(true);
    first.end();
    second.replay();
    expect(takeAnswer(QUESTION)).toBeNull();
  });
});
