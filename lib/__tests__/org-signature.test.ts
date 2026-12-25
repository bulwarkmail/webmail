import { describe, it, expect } from 'vitest';
import {
  buildOrgSignature,
  effectiveSignatureIdentity,
  fillHtmlTemplate,
  fullName,
  fillTextTemplate,
  placeholdersIn,
  sanitizeSignatureDetails,
  signatureFieldsToAsk,
  signatureFieldsUsed,
  signatureValuesFor,
} from '@/lib/org-signature';
import type { Identity } from '@/lib/jmap/types';

const FULL = signatureValuesFor(
  { name: 'Alex Example', email: 'alex@Example.org' },
  { title: 'CEO', department: 'Sales', phone: '+49 30 1', mobile: '+49 170 2' },
  'ACME Ltd',
);
const NO_DETAILS = signatureValuesFor({ name: 'Alex Example', email: 'alex@example.org' }, null, 'ACME Ltd');

describe('placeholder values', () => {
  it('derives identity, domain and company from the identity and the config', () => {
    expect(FULL).toMatchObject({
      name: 'Alex Example',
      email: 'alex@Example.org',
      identity: 'Alex Example <alex@Example.org>',
      domain: 'example.org',
      company: 'ACME Ltd',
      title: 'CEO',
    });
    expect(signatureValuesFor({ name: '', email: 'x@y.test' }, null, '').identity).toBe('x@y.test');
  });

  it('puts the titles around the name in {full_name} and leaves {name} as it is', () => {
    const titled = signatureValuesFor(
      { name: 'John Newman', email: 'john@example.org' },
      { name_prefix: ' Dr. ', name_suffix: 'PhD' },
      '',
    );
    expect(titled).toMatchObject({ name: 'John Newman', full_name: 'Dr. John Newman, PhD', name_prefix: ' Dr. ', name_suffix: 'PhD' });
    expect(titled.identity).toBe('John Newman <john@example.org>');
    expect(NO_DETAILS.full_name).toBe('Alex Example');
    expect(fullName('Jan Novak', 'Ing.', '')).toBe('Ing. Jan Novak');
    expect(fullName('Jan Novak', '', ', Ph.D.')).toBe('Jan Novak, Ph.D.');
    // Titles without a name are no name: the line is dropped like an empty {name}.
    expect(fullName(' ', 'Dr.', 'PhD')).toBe('');
    expect(fillTextTemplate('{full_name}\n{company}', signatureValuesFor({ name: '', email: 'x@y.test' }, { name_prefix: 'Dr.' }, 'ACME')))
      .toBe('ACME');
  });

  it('asks for both titles when a template uses {full_name}, and for one used on its own', () => {
    expect(signatureFieldsUsed({ html: '<p>{full_name}</p>', text: '' })).toEqual(['name_prefix', 'name_suffix']);
    expect(signatureFieldsUsed({ html: '', text: '{name}, {name_suffix}\n{phone}' })).toEqual(['name_suffix', 'phone']);
    expect(signatureFieldsUsed({ html: '<p>{name}</p>', text: '{identity}' })).toEqual([]);
    expect(signatureFieldsToAsk({ html: '{full_name}', text: '', fields: [] })).toEqual(['name_prefix', 'name_suffix']);
  });

  it('finds the placeholders a template uses, and the user fields among them', () => {
    expect(placeholdersIn('{name} {phone} {unknown} {phone}')).toEqual(['name', 'phone']);
    expect(signatureFieldsUsed({ html: '<p>{mobile}</p>', text: '{title}' })).toEqual(['title', 'mobile']);
    expect(signatureFieldsToAsk({ html: '{phone}', text: '', fields: ['department'] })).toEqual(['department', 'phone']);
  });
});

describe('fillTextTemplate', () => {
  it('fills in the titles, as {full_name} and each on its own', () => {
    const values = signatureValuesFor({ name: 'John Newman', email: 'john@example.org' }, { name_prefix: 'Dr.', name_suffix: 'PhD' }, '');
    expect(fillTextTemplate('{full_name}\n{name_prefix} {name} ({name_suffix})', values))
      .toBe('Dr. John Newman, PhD\nDr. John Newman (PhD)');
    expect(fillHtmlTemplate('<p><b>{full_name}</b><br>{email}</p>', values))
      .toBe('<p><b>Dr. John Newman, PhD</b><br>john@example.org</p>');
  });

  it('fills in every placeholder and leaves unknown braces alone', () => {
    expect(fillTextTemplate('{name}, {title}\n{company} ({domain}) {other}', FULL))
      .toBe('Alex Example, CEO\nACME Ltd (example.org) {other}');
  });

  it('drops a line whose placeholders are all empty, and keeps one with some value', () => {
    const template = '{name}\n{title}, {department}\nPhone: {phone}\nMobile: {mobile}\nACME Ltd';
    expect(fillTextTemplate(template, NO_DETAILS)).toBe('Alex Example\nACME Ltd');
    expect(fillTextTemplate(template, { ...NO_DETAILS, department: 'Sales' }))
      .toBe('Alex Example\n, Sales\nACME Ltd');
  });

  it('does not escape in plain text', () => {
    expect(fillTextTemplate('{name}', { name: 'A & <B>' })).toBe('A & <B>');
  });
});

describe('fillHtmlTemplate', () => {
  it('HTML-escapes the values, in text and in attributes', () => {
    const html = fillHtmlTemplate('<p>{name}</p><a href="tel:{phone}">call</a>', {
      name: '<img src=x onerror=alert(1)> & co',
      phone: '1" onclick="x',
    });
    expect(html).toContain('<p>&lt;img src=x onerror=alert(1)&gt; &amp; co</p>');
    expect(html).toContain('href="tel:1&quot; onclick=&quot;x"');
    expect(html).not.toContain('<img');
  });

  it('drops lines between <br>s whose placeholders are all empty, with their line break', () => {
    const template = '<p><b>{name}</b><br>{title}<br>Phone: {phone}<br>Mobile: {mobile}</p><p>ACME Ltd</p>';
    expect(fillHtmlTemplate(template, FULL))
      .toBe('<p><b>Alex Example</b><br>CEO<br>Phone: +49 30 1<br>Mobile: +49 170 2</p><p>ACME Ltd</p>');
    expect(fillHtmlTemplate(template, NO_DETAILS)).toBe('<p><b>Alex Example</b></p><p>ACME Ltd</p>');
    expect(fillHtmlTemplate(template, { ...NO_DETAILS, mobile: '9' }))
      .toBe('<p><b>Alex Example</b><br>Mobile: 9</p><p>ACME Ltd</p>');
  });

  it('drops a paragraph and a table row whose placeholders are all empty', () => {
    const template = '<p>{name}</p><p>Phone: {phone}</p><table><tbody><tr><td>Mobile</td><td>{mobile}</td></tr>'
      + '<tr><td>Web</td><td>example.org</td></tr></tbody></table>';
    expect(fillHtmlTemplate(template, NO_DETAILS))
      .toBe('<p>Alex Example</p><table><tbody><tr><td>Web</td><td>example.org</td></tr></tbody></table>');
  });

  it('goes through a table row with a logo and several lines line by line', () => {
    const row = (cell: string) => `<table><tbody><tr><td><img src="https://acme.test/logo.png"></td><td>${cell}</td></tr></tbody></table>`;
    expect(fillHtmlTemplate(row('ACME GmbH<br>Mobile: {mobile}'), NO_DETAILS)).toBe(row('ACME GmbH'));
    expect(fillHtmlTemplate(row('<p>ACME GmbH</p><p>Mobile: {mobile}</p>'), NO_DETAILS)).toBe(row('<p>ACME GmbH</p>'));
    // An icon in front of the one detail goes with it, as does a column of labels.
    expect(fillHtmlTemplate(row('{mobile}'), NO_DETAILS)).toBe('');
    expect(fillHtmlTemplate('<table><tbody><tr><td>Phone:<br>Mobile:</td><td>{phone}<br>{mobile}</td></tr></tbody></table>', NO_DETAILS)).toBe('');
  });

  it('drops a line whose only placeholder is in a link', () => {
    expect(fillHtmlTemplate('{name}<br><a href="tel:{phone}">Call me</a>', NO_DETAILS)).toBe('Alex Example');
  });

  it('keeps lines and blocks without placeholders, empty ones included', () => {
    expect(fillHtmlTemplate('<p>{mobile}</p><p><br></p><hr><p>Static</p>', NO_DETAILS))
      .toBe('<p><br></p><hr><p>Static</p>');
  });

  it('finds lines inside inline wrappers, the way Outlook and Gmail write signatures', () => {
    const outlook = '<div><span style="font-family:Arial"><b>{name}</b><br>Phone: {phone}<br>Mobile: {mobile}</span></div>';
    expect(fillHtmlTemplate(outlook, { ...NO_DETAILS, phone: '1' }))
      .toBe('<div><span style="font-family:Arial"><b>Alex Example</b><br>Phone: 1</span></div>');
    const gmail = '<div dir="ltr"><font face="arial"><span>{name}<br></span><span>T: {phone}<br></span><span>ACME</span></font></div>';
    expect(fillHtmlTemplate(gmail, NO_DETAILS))
      .toBe('<div dir="ltr"><font face="arial"><span>Alex Example<br></span><span>ACME</span></font></div>');
    expect(fillHtmlTemplate('<p>{name}<br><b>Mobile:</b> <i>{mobile}</i><br>ACME</p>', NO_DETAILS)).toBe('<p>Alex Example<br>ACME</p>');
  });

  it('keeps a logo on a line whose placeholders are empty, and an image that took a placeholder goes', () => {
    expect(fillHtmlTemplate('<div><img src="https://acme.test/logo.png" alt="ACME"> {phone}</div><div>{name}</div>', NO_DETAILS))
      .toBe('<div><img src="https://acme.test/logo.png" alt="ACME"></div><div>Alex Example</div>');
    expect(fillHtmlTemplate('<p>{name}<br><img src="https://acme.test/{title}.png"></p>', NO_DETAILS)).toBe('<p>Alex Example</p>');
  });
});

describe('buildOrgSignature', () => {
  it('is null without a template, and fills both templates otherwise', () => {
    expect(buildOrgSignature({ html: ' ', text: '' }, FULL)).toBeNull();
    expect(buildOrgSignature({ html: '<p>{name}</p>', text: '' }, FULL)).toEqual({ html: '<p>Alex Example</p>', text: '' });
    expect(buildOrgSignature({ html: '', text: '{name}' }, FULL)).toEqual({ html: '', text: 'Alex Example' });
  });
});

describe('effectiveSignatureIdentity', () => {
  const ME = { id: 'me', name: 'Me', email: 'me@example.org', mayDelete: true, htmlSignature: '<b>Mine</b>', textSignature: 'Mine' } as Identity;
  const TEAM = { id: 'team', name: 'Team', email: 'team@example.org', mayDelete: true } as Identity;
  const ORG = { html: '<p>Org</p>', text: 'Org' };
  const NONE = { locked: false, hidden: false };

  it('changes nothing without an organisation signature', () => {
    expect(effectiveSignatureIdentity(ME, ME, null, { locked: true, hidden: false })).toBe(ME);
  });

  it('is the default for an identity without its own signature', () => {
    expect(effectiveSignatureIdentity(ME, ME, ORG, NONE)).toBe(ME);
    expect(effectiveSignatureIdentity(TEAM, TEAM, ORG, NONE)).toEqual({ ...TEAM, htmlSignature: '<p>Org</p>', textSignature: 'Org' });
  });

  it('replaces every signature when locked or hidden, as the sending identity', () => {
    expect(effectiveSignatureIdentity(ME, TEAM, ORG, { locked: true, hidden: false }))
      .toEqual({ ...TEAM, htmlSignature: '<p>Org</p>', textSignature: 'Org' });
    expect(effectiveSignatureIdentity(ME, ME, ORG, { locked: false, hidden: true })?.htmlSignature).toBe('<p>Org</p>');
  });
});

describe('sanitizeSignatureDetails', () => {
  it('keeps the known fields as strings and drops the rest', () => {
    expect(sanitizeSignatureDetails({ name_prefix: 'Dr.', title: 'CEO', phone: 5, mobile: 'x'.repeat(300), extra: 'y' }))
      .toEqual({ name_prefix: 'Dr.', name_suffix: '', title: 'CEO', department: '', phone: '', mobile: 'x'.repeat(200) });
    expect(sanitizeSignatureDetails('nope'))
      .toEqual({ name_prefix: '', name_suffix: '', title: '', department: '', phone: '', mobile: '' });
  });
});
