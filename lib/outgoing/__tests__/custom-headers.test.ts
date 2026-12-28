import { describe, it, expect } from 'vitest';
import { customHeaderProperties } from '../custom-headers';

// Headers a plugin adds in onTransformOutgoingEmail (a classification label,
// for one) go out with the message. Ones that would change the sender, clash
// with what the client writes itself or forge trace headers don't.

describe('customHeaderProperties', () => {
  it('turns plugin headers into JMAP header properties', () => {
    expect(customHeaderProperties({ 'X-Classification': 'Confidential', Sensitivity: 'Company-Confidential' })).toEqual({
      'header:X-Classification:asText': 'Confidential',
      'header:Sensitivity:asText': 'Company-Confidential',
    });
  });

  it('drops headers that say who sent the mail, how it travelled, or that the client writes', () => {
    expect(customHeaderProperties({
      From: 'boss@example.com',
      sender: 'boss@example.com',
      'Reply-To': 'x@evil.example',
      Bcc: 'spy@evil.example',
      'Message-ID': '<x@example.com>',
      'Content-Type': 'text/plain',
      Received: 'from somewhere',
      'Authentication-Results': 'mx; dkim=pass',
      'DKIM-Signature': 'v=1',
      'ARC-Seal': 'i=1',
      'Resent-From': 'a@example.com',
      'X-Priority': '1',
      Importance: 'high',
      'Disposition-Notification-To': 'me@example.com',
    })).toEqual({});
  });

  it('drops values with line breaks or control characters', () => {
    expect(customHeaderProperties({
      'X-Label': 'ok\r\nBcc: spy@evil.example',
      'X-Other': 'a\nb',
      'X-Nul': 'a\u0000b',
    })).toEqual({});
  });

  it('drops invalid names, empty or non-text values and repeats in another case', () => {
    expect(customHeaderProperties({
      'X Bad': 'space',
      'X:Bad': 'colon',
      'X-Ümlaut': 'non-ascii',
      'X-Empty': '   ',
      'X-Number': 5 as unknown as string,
      'X-Label': 'first',
      'x-label': 'second',
    })).toEqual({ 'header:X-Label:asText': 'first' });
  });

  it('ignores anything that is not a plain header map', () => {
    expect(customHeaderProperties(undefined)).toEqual({});
    expect(customHeaderProperties(['X-A'])).toEqual({});
    expect(customHeaderProperties('X-A: b')).toEqual({});
  });

  it('caps the number of headers', () => {
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`X-H${i}`, 'v']));
    expect(Object.keys(customHeaderProperties(many))).toHaveLength(20);
  });
});
