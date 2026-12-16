'use client';

// The kit's Markdown (lazy.tsx loads this chunk on first use): the text an
// assistant writes, drawn with React elements only. There is no HTML path:
// tags in the text show as text. Links are http and https addresses only;
// a click goes to the host (api.ui.openExternalUrl), which runs the user's
// link checks and opens a new tab. Anything else shows as plain text.
//
// What it reads: paragraphs (single line breaks kept), # headings, - * + and
// 1. lists (one level of nesting by indentation), > quotes, ``` code blocks,
// --- rules, **bold**, *italic*, ~~struck~~, `code`, [text](url), <url> and
// bare web addresses.

import * as React from 'react';
import { cn } from '@/lib/cn';
import { openKitLink } from './floating-dropdown-bridge';
import { isOpenableHref } from './kit-shared';

type Block =
  | { type: 'p'; text: string }
  | { type: 'h'; level: number; text: string }
  | { type: 'code'; text: string; lang?: string }
  | { type: 'quote'; blocks: Block[] }
  | { type: 'list'; ordered: boolean; start: number; items: { text: string; children?: Block }[] }
  | { type: 'hr' };

const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;

/** Split the text into blocks. Exported for tests. */
export function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = /^\s*(```|~~~)\s*([\w+-]*)\s*$/.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !new RegExp(`^\\s*${fence[1]}\\s*$`).test(lines[i])) body.push(lines[i++]);
      i++;
      blocks.push({ type: 'code', text: body.join('\n'), ...(fence[2] ? { lang: fence[2] } : {}) });
      continue;
    }
    const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) { blocks.push({ type: 'h', level: heading[1].length, text: heading[2] }); i++; continue; }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { blocks.push({ type: 'hr' }); i++; continue; }
    if (/^\s*>/.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) inner.push(lines[i++].replace(/^\s*>\s?/, ''));
      blocks.push({ type: 'quote', blocks: parseBlocks(inner.join('\n')) });
      continue;
    }
    const first = LIST_ITEM.exec(line);
    if (first) {
      const ordered = /\d/.test(first[2]);
      const baseIndent = first[1].length;
      const items: { text: string; nested: string[] }[] = [];
      while (i < lines.length) {
        const m = LIST_ITEM.exec(lines[i]);
        if (m && m[1].length <= baseIndent + 1 && /\d/.test(m[2]) === ordered) {
          items.push({ text: m[3], nested: [] });
          i++;
        } else if (items.length && lines[i].trim() && /^\s+/.test(lines[i])) {
          // Indented: a nested list or the item's next line.
          const last = items[items.length - 1];
          if (LIST_ITEM.test(lines[i]) || last.nested.length) last.nested.push(lines[i].replace(/^\s{1,4}/, ''));
          else last.text += '\n' + lines[i].trim();
          i++;
        } else break;
      }
      blocks.push({
        type: 'list',
        ordered,
        start: ordered ? parseInt(first[2], 10) || 1 : 1,
        items: items.map((it) => {
          const nested = it.nested.length ? parseBlocks(it.nested.join('\n')).find((b) => b.type === 'list') : undefined;
          return nested ? { text: it.text, children: nested } : { text: it.text };
        }),
      });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^\s*(```|~~~|>|#{1,6}\s)/.test(lines[i]) && !LIST_ITEM.test(lines[i])) para.push(lines[i++]);
    if (para.length === 0) para.push(lines[i++]);
    blocks.push({ type: 'p', text: para.join('\n') });
  }
  return blocks;
}

// Inline marks, tried in this order at each position.
const INLINE = /(`+)([\s\S]*?[^`])\1(?!`)|\[([^\]\n]{1,500})\]\(\s*<?([^)\s>]{1,2000})>?(?:\s+"[^"]*")?\s*\)|<(https?:\/\/[^>\s]{1,2000})>|(https?:\/\/[^\s<]{1,2000}[^\s<.,;:!?)\]'"])|(\*\*|(?<!\w)__)(?=\S)([\s\S]*?\S)\7|(~~)(?=\S)([\s\S]*?\S)~~|(\*|(?<!\w)_)(?=\S)([\s\S]*?\S)\11(?![\w*])|(\n)/g;

function KitMdLink({ href, children }: { href: string; children: React.ReactNode }) {
  if (!isOpenableHref(href)) return <>{children}</>;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={href}
      onClick={(e) => { e.preventDefault(); openKitLink(href); }}
      className="text-primary underline underline-offset-2 hover:no-underline [overflow-wrap:anywhere]"
    >
      {children}
    </a>
  );
}

/** Inline text with its marks as React elements. Exported for tests. */
export function renderInline(text: string, keyBase = 'i', inLink = false): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let last = 0;
  let n = 0;
  // One regex object per call: the text inside a mark is read by a nested call.
  const re = new RegExp(INLINE.source, 'g');
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const key = `${keyBase}-${n++}`;
    if (m[1]) out.push(<code key={key} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.8125rem]">{m[2]}</code>);
    // No link inside a link: its text keeps only its marks.
    else if (m[3] !== undefined) out.push(inLink ? <React.Fragment key={key}>{renderInline(m[3], key, true)}</React.Fragment> : <KitMdLink key={key} href={m[4]}>{renderInline(m[3], key, true)}</KitMdLink>);
    else if (m[5]) out.push(inLink ? m[5] : <KitMdLink key={key} href={m[5]}>{m[5]}</KitMdLink>);
    else if (m[6]) out.push(inLink ? m[6] : <KitMdLink key={key} href={m[6]}>{m[6]}</KitMdLink>);
    else if (m[7]) out.push(<strong key={key} className="font-semibold">{renderInline(m[8], key, inLink)}</strong>);
    else if (m[9]) out.push(<del key={key}>{renderInline(m[10], key, inLink)}</del>);
    else if (m[11]) out.push(<em key={key}>{renderInline(m[12], key, inLink)}</em>);
    else if (m[13]) out.push(<br key={key} />);
    last = re.lastIndex;
    // A zero-length match would loop; the pattern has none, but stay safe.
    if (m[0].length === 0) re.lastIndex++;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function BlockView({ block, k }: { block: Block; k: string }) {
  switch (block.type) {
    case 'p':
      return <p className="break-words">{renderInline(block.text, k)}</p>;
    case 'h': {
      const cls = block.level <= 1 ? 'text-base font-semibold' : block.level === 2 ? 'text-sm font-semibold' : 'text-sm font-medium';
      const Tag = (`h${Math.min(6, block.level + 2)}`) as 'h3';
      return <Tag className={cn(cls, 'text-foreground')}>{renderInline(block.text, k)}</Tag>;
    }
    case 'code':
      return <pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-[0.8125rem] leading-relaxed whitespace-pre" dir="ltr"><code>{block.text}</code></pre>;
    case 'quote':
      return <blockquote className="border-s-2 border-border ps-3 text-muted-foreground space-y-2">{block.blocks.map((b, i) => <BlockView key={i} block={b} k={`${k}-${i}`} />)}</blockquote>;
    case 'hr':
      return <hr className="border-0 h-px bg-border" />;
    case 'list': {
      const Tag = block.ordered ? 'ol' : 'ul';
      return (
        <Tag start={block.ordered && block.start !== 1 ? block.start : undefined} className={cn('ps-5 space-y-1', block.ordered ? 'list-decimal' : 'list-disc')}>
          {block.items.map((item, i) => (
            <li key={i} className="break-words">
              {renderInline(item.text, `${k}-${i}`)}
              {item.children && <div className="mt-1"><BlockView block={item.children} k={`${k}-${i}-c`} /></div>}
            </li>
          ))}
        </Tag>
      );
    }
  }
}

export interface KitMarkdownProps {
  /** The text, in Markdown. */
  children?: string;
  /** Same as children. */
  text?: string;
  /** Shows a caret at the end while the text is still coming in. */
  streaming?: boolean;
}

export function MarkdownImpl({ children, text, streaming = false }: KitMarkdownProps) {
  const source = typeof text === 'string' ? text : typeof children === 'string' ? children : '';
  const blocks = React.useMemo(() => parseBlocks(source), [source]);
  return (
    <div className="bk space-y-2 text-sm leading-relaxed text-foreground" aria-busy={streaming || undefined}>
      {blocks.map((b, i) => <BlockView key={i} block={b} k={`b${i}`} />)}
      {streaming && <span className="inline-block h-4 w-1.5 translate-y-0.5 animate-pulse rounded-sm bg-primary/60" aria-hidden="true" />}
    </div>
  );
}
