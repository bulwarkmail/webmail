import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { finalizeOutgoing, resetSendPipeline, type OutgoingBodies, type OutgoingContext } from '@/lib/outgoing/send-pipeline';
import { registerOrgOutgoing } from '@/lib/org/outgoing';
import { policyForSender } from '@/lib/org/signature-state';
import { DEFAULT_POLICY, type SettingsPolicy } from '@/lib/admin/types';
import { DEFAULT_ORGANISATION_POLICY, type OrganisationPolicy } from '@/lib/admin/organisation-policy';
import { resolvePolicy } from '@/lib/admin/policy-scopes';
import { usePolicyStore } from '@/stores/policy-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useIdentityStore } from '@/stores/identity-store';
import type { Identity } from '@/lib/jmap/types';

/** Both finaliser stages, as a send without plugins runs them. */
const finalizeAll = (bodies: OutgoingBodies, context: OutgoingContext) =>
  finalizeOutgoing(finalizeOutgoing(bodies, context), context, 'last');

const CONTEXT: OutgoingContext = {
  surface: 'composer',
  to: ['bob@example.com'],
  cc: [],
  bcc: [],
  fromEmail: 'alice@example.org',
  identityId: 'id-alice',
  mode: 'reply',
  plainText: false,
};

const SIGNATURE = { html: '<p><b>{name}</b><br>Phone: {phone}</p>', text: '{name}\nPhone: {phone}', fields: ['phone' as const] };

function setPolicy(options: { locked?: boolean; signature?: typeof SIGNATURE } = {}) {
  const policy: SettingsPolicy = {
    ...DEFAULT_POLICY,
    restrictions: options.locked ? { signature: { locked: true } } : {},
    organisation: { ...DEFAULT_ORGANISATION_POLICY, signature: options.signature ?? SIGNATURE },
  };
  usePolicyStore.setState({ policy, rawPolicy: policy, subject: null });
}

describe('locked organisation signature on send', () => {
  beforeEach(() => {
    resetSendPipeline();
    registerOrgOutgoing();
    useIdentityStore.setState({ identities: [{ id: 'id-alice', name: 'Alice', email: 'alice@example.org', mayDelete: false } as Identity] });
    useSettingsStore.setState({ signatureDetails: { name_prefix: '', name_suffix: '', title: '', department: '', phone: '+49 1', mobile: '' }, signatureSeparatorEnabled: true });
    setPolicy({ locked: true });
  });
  afterEach(() => {
    resetSendPipeline();
    usePolicyStore.setState({ policy: DEFAULT_POLICY, rawPolicy: DEFAULT_POLICY });
  });

  it('puts it back once when the user deleted it from an HTML mail', () => {
    const out = finalizeAll({ html: '<div><p>Hi</p></div>', text: 'Hi' }, CONTEXT);
    expect(out.html).toBe('<div><p>Hi</p></div><br><br>-- <br><p><b>Alice</b><br>Phone: +49 1</p>');
    expect(out.text).toBe('Hi\n\n-- \nAlice\nPhone: +49 1');
    // A second pass finds it and adds nothing.
    expect(finalizeAll(out, CONTEXT)).toEqual(out);
  });

  it('puts it back in a plain-text mail', () => {
    const out = finalizeAll({ text: 'Hi' }, { ...CONTEXT, plainText: true });
    expect(out).toEqual({ html: undefined, text: 'Hi\n\n-- \nAlice\nPhone: +49 1' });
  });

  it('leaves a mail that carries it alone', () => {
    const html = '<div><p>Hi</p></div><p data-signature-block="separator">-- </p><div data-signature-block-node=""><p><b>Alice</b><br>Phone: +49 1</p></div>';
    const bodies = { html, text: 'Hi\n\n-- \nAlice\nPhone: +49 1' };
    expect(finalizeAll(bodies, CONTEXT)).toEqual(bodies);
    const text = { text: 'Hi\n\n-- \nAlice\nPhone: +49 1\n\nOn Monday Bob wrote:\n> question' };
    expect(finalizeAll(text, { ...CONTEXT, plainText: true })).toEqual(text);
  });

  it('does not count the copy in the quoted message', () => {
    const html = '<div><p>Hi</p><blockquote><p><b>Alice</b><br>Phone: +49 1</p></blockquote></div>';
    const out = finalizeAll({ html, text: 'Hi\n\n> Alice\n> Phone: +49 1' }, CONTEXT);
    expect(out.html!.split('Phone: +49 1').length - 1).toBe(2);
    expect(out.text.endsWith('-- \nAlice\nPhone: +49 1')).toBe(true);
  });

  it('does nothing when the signature is not locked', () => {
    setPolicy();
    const bodies = { html: '<div><p>Hi</p></div>', text: 'Hi' };
    expect(finalizeAll(bodies, CONTEXT)).toEqual(bodies);
  });
});

describe('policyForSender', () => {
  const raw: SettingsPolicy = {
    ...DEFAULT_POLICY,
    scopes: [
      { id: 'team', label: 'Team', match: { groups: ['team@example.org'] }, policy: { organisation: { signature: { html: 'Team signature' } } } },
      { id: 'sales', label: 'Sales', match: { groups: ['sales@example.org'] }, policy: { organisation: { signature: { html: 'Sales signature' } } } },
    ],
  };
  const subject = { email: 'alice@example.org', groups: ['team@example.org', 'sales@example.org'] };
  const view = {
    policy: resolvePolicy(raw, subject).policy,
    rawPolicy: raw,
    subject,
    resolveFor: (s: typeof subject | null) => resolvePolicy(raw, s).policy,
  };

  it("gives a group's identity that group's scopes, and the user's own identities the account's", () => {
    expect(policyForSender(view, 'TEAM@example.org').organisation?.signature.html).toBe('Team signature');
    expect(policyForSender(view, 'sales@example.org').organisation?.signature.html).toBe('Sales signature');
    // The account matches both groups; the later scope wins for its own addresses.
    expect(policyForSender(view, 'alice@example.org').organisation?.signature.html).toBe('Sales signature');
    expect(policyForSender(view, 'alias@other.test')).toBe(view.policy);
  });
});

describe('disclaimer on send', () => {
  function setDisclaimer(disclaimer: { html: string; text: string }) {
    const policy: SettingsPolicy = { ...DEFAULT_POLICY, organisation: { ...DEFAULT_ORGANISATION_POLICY, disclaimer } };
    usePolicyStore.setState({ policy, rawPolicy: policy, subject: null });
  }

  beforeEach(() => {
    resetSendPipeline();
    registerOrgOutgoing();
    useIdentityStore.setState({ identities: [{ id: 'id-alice', name: 'Alice', email: 'alice@example.org', mayDelete: false } as Identity] });
  });
  afterEach(() => {
    resetSendPipeline();
    usePolicyStore.setState({ policy: DEFAULT_POLICY, rawPolicy: DEFAULT_POLICY });
  });

  it('goes below everything: a line and the HTML, a blank line and the text', () => {
    setDisclaimer({ html: '<p>Confidential <b>{domain}</b></p>', text: 'Confidential {domain}' });
    const out = finalizeAll({ html: '<div><p>Hi</p><blockquote>quote</blockquote></div>', text: 'Hi\n\n> quote\n' }, CONTEXT);
    expect(out.html).toBe('<div><p>Hi</p><blockquote>quote</blockquote></div><hr><div data-org-disclaimer=""><p>Confidential <b>example.org</b></p></div>');
    expect(out.text).toBe('Hi\n\n> quote\n\nConfidential example.org');
  });

  it('makes the text from the HTML when there is none, and only text for a plain-text mail', () => {
    setDisclaimer({ html: '<p>Line one</p><p>Line two</p>', text: '' });
    expect(finalizeAll({ html: '<div>Hi</div>', text: 'Hi' }, CONTEXT).text).toBe('Hi\n\nLine one\nLine two');
    expect(finalizeAll({ text: 'Hi' }, { ...CONTEXT, plainText: true })).toEqual({ html: undefined, text: 'Hi\n\nLine one\nLine two' });
  });

  it('is added once: not again to a body that ends with it, but also to a reply quoting it', () => {
    setDisclaimer({ html: '', text: 'Confidential.' });
    const once = finalizeAll({ html: '<div>Hi</div>', text: 'Hi' }, CONTEXT);
    expect(once.html).toBe('<div>Hi</div><hr><div data-org-disclaimer="">Confidential.</div>');
    expect(finalizeAll(once, CONTEXT)).toEqual(once);
    const reply = finalizeAll({ text: 'Thanks\n\n> Hi\n>\n> Confidential.' }, { ...CONTEXT, plainText: true });
    expect(reply.text).toBe('Thanks\n\n> Hi\n>\n> Confidential.\n\nConfidential.');
    // An HTML reply's text part carries the quote without "> ".
    const htmlReply = finalizeAll({ html: '<div><p>Thanks</p><blockquote><p>Hi</p><p>Confidential.</p></blockquote></div>', text: 'Thanks\n\nHi\n\nConfidential.' }, CONTEXT);
    expect(htmlReply.html!.split('Confidential.').length - 1).toBe(2);
    expect(htmlReply.text).toBe('Thanks\n\nHi\n\nConfidential.\n\nConfidential.');
  });

  it('comes after a locked signature that was put back', () => {
    const policy: SettingsPolicy = {
      ...DEFAULT_POLICY,
      restrictions: { signature: { locked: true } },
      organisation: { ...DEFAULT_ORGANISATION_POLICY, signature: { html: '', text: 'Sig {name}', fields: [] }, disclaimer: { html: '', text: 'Disclaimer' } },
    };
    usePolicyStore.setState({ policy, rawPolicy: policy, subject: null });
    const out = finalizeAll({ text: 'Hi' }, { ...CONTEXT, plainText: true });
    expect(out.text).toBe('Hi\n\n-- \nSig Alice\n\nDisclaimer');
  });
});

const count = (haystack: string | undefined, needle: string) => (haystack ?? '').split(needle).length - 1;

function setOrganisation(organisation: Partial<OrganisationPolicy>, locked = true) {
  const policy: SettingsPolicy = {
    ...DEFAULT_POLICY,
    restrictions: locked ? { signature: { locked: true } } : {},
    organisation: { ...DEFAULT_ORGANISATION_POLICY, ...organisation },
  };
  usePolicyStore.setState({ policy, rawPolicy: policy, subject: null });
}

// The finalisers check and fix the HTML and the text part each on its own,
// against the matching template, by whole lines. Running them twice (a
// message sent again after Undo) adds nothing.
describe('HTML and text templates that differ', () => {
  const PARTS: OutgoingContext = { ...CONTEXT, mode: 'compose', forwardedSeparator: '---------- Forwarded message ----------' };

  beforeEach(() => {
    resetSendPipeline();
    registerOrgOutgoing();
    useIdentityStore.setState({ identities: [{ id: 'id-alice', name: 'Alice', email: 'alice@example.org', mayDelete: false } as Identity] });
    useSettingsStore.setState({ signatureDetails: { name_prefix: '', name_suffix: '', title: '', department: '', phone: '+49 1', mobile: '' }, signatureSeparatorEnabled: true });
  });
  afterEach(() => {
    resetSendPipeline();
    usePolicyStore.setState({ policy: DEFAULT_POLICY, rawPolicy: DEFAULT_POLICY });
  });

  describe('locked signature, HTML and text templates that differ', () => {
    const signature = { html: '<table><tr><td>Phone</td><td>{phone}</td></tr></table>', text: 'Call us: {phone}', fields: [] };

    it('leaves a body that carries it alone, also when finalised twice', () => {
      setOrganisation({ signature });
      const html = '<div><p>Hi</p></div><br><br>-- <br><table><tr><td>Phone</td><td>+49 1</td></tr></table>';
      const bodies = { html, text: 'Hi\n\n-- \nPhone +49 1' };
      expect(finalizeAll(bodies, PARTS)).toEqual(bodies);
      const plain = { text: 'Hi\n\n-- \nCall us: +49 1' };
      expect(finalizeAll(finalizeOutgoing(plain, { ...PARTS, plainText: true }), { ...PARTS, plainText: true })).toEqual(plain);
    });

    it('puts it back in each part with that part\'s template, once', () => {
      setOrganisation({ signature });
      const once = finalizeAll({ html: '<div><p>Hi</p></div>', text: 'Hi' }, PARTS);
      expect(count(once.html, '<td>+49 1</td>')).toBe(1);
      expect(once.text).toBe('Hi\n\n-- \nCall us: +49 1');
      expect(finalizeAll(once, PARTS)).toEqual(once);
    });

    it('counts a signature with a link as there', () => {
      setOrganisation({ signature: { html: '<p>{name}<br><a href="https://acme.test">acme.test</a></p>', text: '', fields: [] } });
      const html = '<div><p>Hi</p></div><br><br>-- <br><p>Alice<br><a href="https://acme.test">acme.test</a></p>';
      expect(finalizeAll({ html, text: 'Hi\n\n-- \nAlice\nacme.test' }, PARTS).html).toBe(html);
    });

    it('matches whole lines: a word the user typed is not the signature', () => {
      setOrganisation({ signature: { html: '', text: 'ACME', fields: [] } });
      const out = finalizeAll({ text: 'ACME rocks' }, { ...PARTS, plainText: true });
      expect(out.text).toBe('ACME rocks\n\n-- \nACME');
    });

    it('does not count the copy in a forwarded message', () => {
      setOrganisation({ signature: { html: '', text: '{name}\nACME', fields: [] } });
      // (The very end counts: that is where the composer appends it below a forward.)
      const text = 'FYI\n\n---------- Forwarded message ----------\nFrom: Alice\n\nOld text\n\n-- \nAlice\nACME\n\nSent on the road';
      const out = finalizeAll({ text }, { ...PARTS, plainText: true, mode: 'forward' });
      expect(count(out.text, 'ACME')).toBe(2);
    });
  });

  describe('disclaimer, HTML and text templates that differ', () => {
    const disclaimer = { html: '<p>Confidential. <a href="https://x.test/imprint">Imprint</a></p>', text: 'Confidential. Imprint: https://x.test/imprint' };

    it('is added once to each part, also when finalised twice', () => {
      setOrganisation({ disclaimer }, false);
      const once = finalizeAll({ html: '<div>Hi</div>', text: 'Hi' }, PARTS);
      expect(count(once.html, 'Confidential.')).toBe(1);
      expect(once.text).toBe('Hi\n\nConfidential. Imprint: https://x.test/imprint');
      expect(finalizeAll(once, PARTS)).toEqual(once);
    });

    it('is not added again to a draft that came back from Undo through the editor', () => {
      setOrganisation({ disclaimer }, false);
      // The editor drops the wrapper's marker; the text part is made from the HTML.
      const html = '<div><p>Hi</p><hr><p>Confidential. <a href="https://x.test/imprint">Imprint</a></p></div>';
      const bodies = { html, text: 'Hi\n\nConfidential. Imprint <https://x.test/imprint>' };
      expect(finalizeAll(bodies, PARTS)).toEqual(bodies);
    });
  });
});
