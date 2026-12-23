// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { parseXmlData } from '../xml-scan';

const XHTML = 'http://www.w3.org/1999/xhtml';
const namespaces = (doc: Document | null) => Array.from(doc!.getElementsByTagName('*'), (el) => el.namespaceURI);

describe('XML read for its data', () => {
  it('reads text, attributes and prefixes as they are', () => {
    const doc = parseXmlData('<?xml version="1.0"?><!-- a --><w:d xmlns:w="urn:w" a="1 &lt; 2&#10;3"><w:p>x &amp; y</w:p><![CDATA[<z>]]></w:d>')!;
    expect(doc.documentElement.namespaceURI).toBe('urn:w');
    expect(doc.documentElement.getAttribute('a')).toBe('1 < 2\n3');
    expect(doc.documentElement.textContent).toBe('x & y<z>');
  });

  it.each([
    ['as the default', `<d><style xmlns="${XHTML}">a</style></d>`],
    ['under a prefix', `<d xmlns:h='${XHTML}'><h:style>a</h:style></d>`],
    ['written with references', '<d><style xmlns="http://www.w3.org/1999/xht&#109;l">a</style></d>'],
    ['of SVG', '<d><style xmlns="http://www.w3.org/2000/svg">a</style></d>'],
    ['of MathML', '<d><style xmlns="http://www.w3.org/1998/Math/MathML">a</style></d>'],
  ])('builds no page elements for a namespace %s', (_name, xml) => {
    const doc = parseXmlData(xml);
    expect(namespaces(doc).some((ns) => ns?.startsWith('http://www.w3.org/'))).toBe(false);
    expect(doc!.getElementsByTagNameNS('*', 'style')[0].textContent).toBe('a');
  });

  it('keeps a text that quotes a namespace', () => {
    expect(parseXmlData(`<d xmlns:x="${XHTML}">write xmlns="${XHTML}" here</d>`)!.documentElement.textContent).toBe(`write xmlns="${XHTML}" here`);
  });

  it('gives nothing for what is no XML or has a document type', () => {
    for (const xml of ['<d>', '<d a=1/>', '<d></e>', `<!DOCTYPE d><d/>`, `<!DOCTYPE d [<!ENTITY n "${XHTML}">]><d xmlns="&n;"/>`]) expect(parseXmlData(xml)).toBeNull();
  });
});
