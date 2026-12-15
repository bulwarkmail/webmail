import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Text from '@tiptap/extension-text';

import { DevicePolicyHost } from '@/components/device/device-policy-host';
import { QuotedHtml, buildQuotedHtmlBlock } from '@/components/email/quoted-html';
import { DEVICE_ACCOUNT_ATTR, NO_SAVE_MEDIA_IMPORTANT_CSS, deviceAccountOf } from '@/lib/device-frame';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import { DEFAULT_ORGANISATION_POLICY } from '@/lib/admin/organisation-policy';
import { usePolicyStore } from '@/stores/policy-store';
import { useAuthStore } from '@/stores/auth-store';

// "No downloads" in the app's own page: the PDF preview's canvas, the reply
// quote (a shadow root), plugin HTML and structured-mail cards had no
// handler, so a right-click saved a picture or a drag took it out. One
// page-wide listener (DevicePolicyHost) now covers every render path,
// marked or not.

function setNoDownloads(on: boolean) {
  const policy = { ...DEFAULT_POLICY, organisation: { ...DEFAULT_ORGANISATION_POLICY, devices: { ...DEFAULT_ORGANISATION_POLICY.devices, noDownloads: on } } };
  usePolicyStore.setState({ policy, rawPolicy: policy, subject: null, loaded: true });
}

/** Whether the page refused the event on `element` (it was cancelled). */
function refused(element: Element, type: 'contextmenu' | 'dragstart'): boolean {
  const event = new Event(type, { bubbles: true, cancelable: true, composed: true });
  element.dispatchEvent(event);
  return event.defaultPrevented;
}

const initialPolicy = usePolicyStore.getState();
const initialAuth = useAuthStore.getState();
let editor: Editor | null = null;
beforeEach(() => {
  useAuthStore.setState({ activeAccountId: 'acc-a', getAllConnectedClients: (() => new Map()) as never });
});
afterEach(() => {
  editor?.destroy();
  editor = null;
  document.body.querySelectorAll('[data-test-region]').forEach((el) => el.remove());
  usePolicyStore.setState(initialPolicy, true);
  useAuthStore.setState(initialAuth, true);
});

function region(html: string): HTMLElement {
  const div = document.createElement('div');
  div.setAttribute('data-test-region', '');
  div.innerHTML = html;
  document.body.append(div);
  return div;
}

describe('pictures in the app page under "No downloads"', () => {
  it('can\'t be saved or dragged out on any render path, a canvas and a shadow root included', () => {
    setNoDownloads(true);
    render(<DevicePolicyHost />);
    // A plugin's HTML or a structured-mail card: no marker, the strictest account decides.
    const plain = region('<img src="cid:a">').querySelector('img')!;
    // The PDF preview draws its pages to a canvas.
    const canvas = region('<canvas></canvas>').querySelector('canvas')!;
    // The reply quote lives in a shadow root.
    const host = region('<div></div>').firstElementChild!;
    const shadowImg = document.createElement('img');
    host.attachShadow({ mode: 'open' }).append(shadowImg);
    for (const picture of [plain, canvas, shadowImg]) {
      expect(refused(picture, 'contextmenu'), picture.tagName).toBe(true);
      expect(refused(picture, 'dragstart'), picture.tagName).toBe(true);
    }
    // Not a picture: a link's context menu stays.
    expect(refused(region('<a href="https://x.example">x</a>').querySelector('a')!, 'contextmenu')).toBe(false);
  });

  it('keep the app\'s own drag sources working, but not a context menu on their pictures', () => {
    setNoDownloads(true);
    render(<DevicePolicyHost />);
    const avatar = region('<div draggable="true"><img src="cid:a"></div>').querySelector('img')!;
    expect(refused(avatar, 'dragstart')).toBe(false);
    expect(refused(avatar, 'contextmenu')).toBe(true);
  });

  it('are left alone while the policy is off', () => {
    setNoDownloads(false);
    render(<DevicePolicyHost />);
    const picture = region('<img src="cid:a">').querySelector('img')!;
    expect(refused(picture, 'contextmenu')).toBe(false);
    expect(refused(picture, 'dragstart')).toBe(false);
  });

  it('follow the account a marked region names, also from inside a shadow root', () => {
    const outer = region(`<div ${DEVICE_ACCOUNT_ATTR}="acc-b"><div><span></span></div></div>`);
    const span = outer.querySelector('span')!;
    expect(deviceAccountOf(span)).toBe('acc-b');
    const inShadow = document.createElement('img');
    span.attachShadow({ mode: 'open' }).append(inShadow);
    expect(deviceAccountOf(inShadow)).toBe('acc-b');
    expect(deviceAccountOf(region('<img>').querySelector('img')!)).toBeUndefined();
  });
});

describe('the reply quote under "No downloads"', () => {
  function quoteStyles(): string[] {
    editor = new Editor({ extensions: [Document, Paragraph, Text, QuotedHtml], content: buildQuotedHtmlBlock('<p>Hi</p><img src="cid:a">') });
    const host = editor.view.dom.querySelector('.quoted-html-island') as HTMLElement;
    return Array.from(host.shadowRoot!.querySelectorAll('style'), (style) => style.textContent ?? '');
  }

  it('carries the drag and long-press rules into its shadow root, where the page\'s CSS doesn\'t reach', () => {
    setNoDownloads(true);
    expect(quoteStyles()).toContain(NO_SAVE_MEDIA_IMPORTANT_CSS);
  });

  it('carries nothing while the policy is off', () => {
    setNoDownloads(false);
    expect(quoteStyles()).not.toContain(NO_SAVE_MEDIA_IMPORTANT_CSS);
  });
});

describe('received content', () => {
  it('can\'t make itself one of the app\'s drag sources', async () => {
    const { sanitizeEmailHtml, sanitizeComposerIslandHtml, sanitizeEmailBodyForIframe } = await import('@/lib/email-sanitization');
    const html = '<div draggable="true"><img src="cid:a"></div>';
    expect(sanitizeEmailHtml(html)).not.toContain('draggable');
    expect(sanitizeComposerIslandHtml(html)).not.toContain('draggable');
    expect(sanitizeEmailBodyForIframe(html, true).html).not.toContain('draggable');
  });
});
