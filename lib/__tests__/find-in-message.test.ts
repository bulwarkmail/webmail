import { afterEach, describe, expect, it } from 'vitest';
import { findInMessage } from '../find-in-message';

afterEach(() => { document.body.innerHTML = ''; });
const texts = (html: string, query: string) => {
  document.body.innerHTML = html;
  return findInMessage(document.body, query).map(String);
};

describe('findInMessage', () => {
  it('finds every place, in any case and across bold', () => {
    expect(texts('<p>The Offer and an of<b>fer</b></p>', 'offer')).toEqual(['Offer', 'offer']);
  });

  it('doesn\'t join two paragraphs, and leaves out what isn\'t shown', () => {
    expect(texts('<div>of</div><div>fer</div><div style="display:none">offer</div><style>.offer{}</style>', 'offer')).toEqual([]);
  });

  it('looks into the frame of an HTML message', () => {
    const frame = document.body.appendChild(document.createElement('iframe'));
    frame.contentDocument!.body.innerHTML = '<p>your offer</p>';
    expect(findInMessage(document.body, 'offer')).toHaveLength(1);
  });
});
