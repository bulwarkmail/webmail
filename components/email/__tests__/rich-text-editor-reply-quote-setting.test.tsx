import { render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import React from 'react';

import { buildEmbeddedSignatureHtml, htmlComposeBodyToPlainText, plainComposeBodyToHtml, readQuoteIsland } from '../compose-format';
import { RichTextEditor } from '../rich-text-editor';
import { useSettingsStore } from '@/stores/settings-store';

// "Quoted text in replies" in Settings > Composing (#1800): a reply opens with
// the quoted messages folded behind ••• or shown in full.

const REPLY = '<p></p><p data-reply-quote-start="true">On Tuesday, C wrote:</p><div data-quoted-html=""><p>Original text</p></div>';

function openReply() {
  const view = render(<RichTextEditor content={REPLY} onChange={() => {}} />);
  return view.container;
}

afterEach(() => {
  useSettingsStore.setState({ replyQuoteDisplay: 'collapsed' });
});

describe('quoted text in replies', () => {
  it('starts folded by default', async () => {
    const container = openReply();
    const toggle = await waitFor(() => {
      const button = container.querySelector('[data-reply-quote-toggle]');
      expect(button).not.toBeNull();
      return button!;
    });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(container.querySelector('[data-reply-quote-collapsed]')).not.toBeNull();
  });

  it('starts shown in full when the setting is Expanded', async () => {
    useSettingsStore.setState({ replyQuoteDisplay: 'expanded' });
    const container = openReply();
    const toggle = await waitFor(() => {
      const button = container.querySelector('[data-reply-quote-toggle]');
      expect(button).not.toBeNull();
      return button!;
    });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(container.querySelector('[data-reply-quote-collapsed]')).toBeNull();
  });
});

it('folds the original after a signed reply switches to plain text and back (#2094)', async () => {
  const identity = { textSignature: 'Best, Alice' };
  const options = { separator: true, quoteHeader: 'On Tuesday, C wrote:' };
  const html = '<p>Answer</p>' + buildEmbeddedSignatureHtml(identity, { ...options, embed: true }) + REPLY;
  const text = htmlComposeBodyToPlainText(html, identity, options);
  const island = readQuoteIsland(html)!;
  const quote = { ...island, text: text.slice(text.indexOf(island.header)) };
  const content = plainComposeBodyToHtml(text, identity, { ...options, quote });
  const { container } = render(<RichTextEditor content={content} onChange={() => {}} />);
  await waitFor(() => expect(container.querySelector('[data-reply-quote-toggle]')).toHaveAttribute('aria-expanded', 'false'));
  expect(container.querySelector('[data-reply-quote-collapsed]')).not.toBeNull();
  expect(container.querySelector('[data-signature-block="separator"]')).not.toBeNull();
});
