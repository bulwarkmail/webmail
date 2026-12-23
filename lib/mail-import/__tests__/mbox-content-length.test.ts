// A Content-Length header is whatever the sender of that mail wrote
// (Thunderbird and Google Takeout keep a message's own headers). A wrong one
// must not make the messages after it disappear.
import { describe, expect, it } from 'vitest';
import { MboxSplitter, type MboxMessage } from '@/lib/mail-import/mbox';

const enc = new TextEncoder();
const dec = new TextDecoder();

function split(text: string, maxMessageBytes: number): MboxMessage[] {
  const splitter = new MboxSplitter({ maxMessageBytes });
  const bytes = enc.encode(text);
  const out: MboxMessage[] = [];
  // Small chunks, as a large file arrives.
  for (let at = 0; at < bytes.length; at += 4096) out.push(...splitter.push(bytes.subarray(at, at + 4096)));
  out.push(...splitter.end());
  return out;
}

const message = (n: number, extraHeader = '') =>
  `From sender${n}@example.org Tue May  5 10:11:12 2020\nSubject: message ${n}\n${extraHeader}\nBody of message ${n}. ${'x'.repeat(200)}\n\n`;

const subjects = (messages: MboxMessage[]) =>
  messages.filter((m) => !m.tooLarge).map((m) => /Subject: (.*)/.exec(dec.decode(m.parts[0]))?.[1]);

// The server's upload limit stands in for maxMessageBytes: 10 KB here, and each message is about 300 bytes.
const LIMIT = 10 * 1024;

describe('an mbox with a wrong Content-Length header', () => {
  it('still gives every message after it', () => {
    const count = 200; // about 60 KB, six times the limit
    const text = message(1, 'Content-Length: 99999999999\n') + Array.from({ length: count - 1 }, (_, i) => message(i + 2)).join('');
    const got = split(text, LIMIT);
    expect(got.filter((m) => m.tooLarge)).toHaveLength(0);
    expect(subjects(got)).toHaveLength(count);
    expect(subjects(got).at(-1)).toBe(`message ${count}`);
  });

  it('gives the same messages as the file without that header', () => {
    const rest = Array.from({ length: 120 }, (_, i) => message(i + 2)).join('');
    const clean = split(message(1) + rest, LIMIT);
    const wrong = split(message(1, 'Content-Length: 4294967295\n') + rest, LIMIT);
    expect(subjects(wrong)).toEqual(subjects(clean));
  });

  it('gives them for any length, limit and way the file arrives', () => {
    const rest = Array.from({ length: 30 }, (_, i) => message(i + 2)).join('');
    const expected = subjects(split(message(1) + rest, 700));
    expect(expected).toHaveLength(31);
    for (const claim of ['1', '250', '700', '701', '1500', '5000', '99999999999999999999', '-5', 'many', '700\nContent-Length: 99999']) {
      for (const limit of [600, 700, 1000, 3000, 1 << 20]) {
        const got = split(message(1, `Content-Length: ${claim}\n`) + rest, limit);
        expect(subjects(got), `${claim}, limit ${limit}`).toEqual(expected);
      }
    }
  });

  it('skips only the message that is too large itself', () => {
    const big = message(1, 'Content-Length: 99999999\n').trimEnd() + 'y'.repeat(20_000) + '\n\n';
    const got = split(big + message(2) + message(3), LIMIT);
    expect(got.map((m) => m.tooLarge)).toEqual([true, false, false]);
    expect(subjects(got)).toEqual(['message 2', 'message 3']);
  });

  it('still keeps a message whole when its length is right', () => {
    const body = 'Hi\n\nFrom bob@example.org Wed May  6 11:00:00 2020\nis how a line in this mail begins.\n';
    const whole = `From a@example.org Tue May  5 10:11:12 2020\nSubject: message 1\nContent-Length: ${body.length}\n\n${body}\n`;
    expect(subjects(split(whole + message(2), LIMIT))).toEqual(['message 1', 'message 2']);
  });
});

describe('an mbox with a line of many megabytes', () => {
  const long = 'z'.repeat(3 * (1 << 20));
  const text = (parts: Uint8Array[]) => parts.map((part) => dec.decode(part)).join('');

  it('keeps the line and the messages around it', () => {
    const file = message(1) + message(2).trimEnd() + `\n\n${long}\nend\n\n` + message(3);
    const got = split(file, 1 << 24);
    expect(subjects(got)).toEqual(['message 1', 'message 2', 'message 3']);
    expect(text(got[1].parts)).toContain(`xx\n\n${long}\nend\n`);
  });

  it('skips the message, not the rest, when it is over the limit', () => {
    const got = split(message(1) + message(2).trimEnd() + `\n${long}\n\n` + message(3), LIMIT);
    expect(got.map((m) => m.tooLarge)).toEqual([false, true, false]);
    expect(split(long + '\n' + message(1), LIMIT).map((m) => m.tooLarge)).toEqual([false]);
  });
});
