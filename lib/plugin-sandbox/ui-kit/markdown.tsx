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
// bare web addresses. A link whose text is not its address is followed by
// the host it leads to.

import * as React from 'react';
import { stripBidiControls } from '@/lib/bidi';
import { cn } from '@/lib/cn';
import { openKitLink } from './floating-dropdown-bridge';
import { isOpenableHref } from './kit-shared';
import { inlineTokens, type InlineToken } from './markdown-inline';

type Block =
  | { type: 'p'; text: string }
  | { type: 'h'; level: number; text: string }
  | { type: 'code'; text: string; lang?: string }
  | { type: 'quote'; blocks: Block[] }
  | { type: 'list'; ordered: boolean; start: number; items: { text: string; children?: Block[] }[] }
  | { type: 'hr' };

const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;

/** Quotes and lists nest this deep; what is deeper shows as text of the last level. */
const MAX_NESTING = 20;

/** The text of a `# heading` line without its closing #s and the spaces around, or null when it is none. */
function headingOf(line: string): { level: number; text: string } | null {
  const open = /^\s{0,3}(#{1,6})\s+(?=\S|$)/.exec(line);
  if (!open) return null;
  const rest = line.slice(open[0].length).trimEnd();
  let end = rest.length;
  while (end > 0 && rest[end - 1] === '#') end--;
  const text = rest.slice(0, end).trimEnd();
  // A line break of its own kind inside: no single line of text.
  return /[\u2028\u2029]/.test(text) ? null : { level: open[1].length, text };
}

/** Split the text into blocks. Exported for tests. */
export function parseBlocks(source: string, depth = 0): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = /^(```|~~~)\s*([\w+-]*)$/.exec(line.trim());
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !new RegExp(`^\\s*${fence[1]}\\s*$`).test(lines[i])) body.push(lines[i++]);
      i++;
      blocks.push({ type: 'code', text: body.join('\n'), ...(fence[2] ? { lang: fence[2] } : {}) });
      continue;
    }
    const heading = headingOf(line);
    if (heading) { blocks.push({ type: 'h', ...heading }); i++; continue; }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { blocks.push({ type: 'hr' }); i++; continue; }
    if (depth < MAX_NESTING && /^\s*>/.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) inner.push(lines[i++].replace(/^\s*>\s?/, ''));
      blocks.push({ type: 'quote', blocks: parseBlocks(inner.join('\n'), depth + 1) });
      continue;
    }
    const first = LIST_ITEM.exec(line);
    if (first) {
      const ordered = /\d/.test(first[2]);
      const baseIndent = first[1].length;
      const items: { text: string; nested: string[] }[] = [];
      // The code block open under an item: its lines keep their own indentation, and empty ones belong to it.
      let code: { mark: string; indent: RegExp } | null = null;
      while (i < lines.length) {
        const m = LIST_ITEM.exec(lines[i]);
        if (code) {
          const text = lines[i++].replace(code.indent, '');
          items[items.length - 1].nested.push(text);
          if (text.trim() === code.mark) code = null;
        } else if (m && m[1].length <= baseIndent + 1 && /\d/.test(m[2]) === ordered) {
          items.push({ text: m[3], nested: [] });
          i++;
        } else if (items.length && lines[i].trim() && /^\s+/.test(lines[i])) {
          // Indented: a nested list or the item's next line.
          const last = items[items.length - 1];
          const opens = /^(```|~~~)\s*[\w+-]*$/.exec(lines[i].trim());
          if (LIST_ITEM.test(lines[i]) || last.nested.length || opens) {
            last.nested.push(lines[i].replace(/^\s{1,4}/, ''));
            if (opens) code = { mark: opens[1], indent: new RegExp(`^\\s{0,${Math.min(4, lines[i].search(/\S/))}}`) };
          } else last.text += '\n' + lines[i].trim();
          i++;
        } else break;
      }
      blocks.push({
        type: 'list',
        ordered,
        start: ordered ? parseInt(first[2], 10) || 1 : 1,
        items: items.map((it) => {
          if (it.nested.length === 0) return { text: it.text };
          if (depth >= MAX_NESTING) return { text: [it.text, ...it.nested].join('\n') };
          return { text: it.text, children: parseBlocks(it.nested.join('\n'), depth + 1) };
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


/** What inline text reads as, without its marks. */
function plainText(tokens: InlineToken[]): string {
  return tokens.map((token) => {
    if (token.kind === 'break') return ' ';
    if (token.kind === 'text' || token.kind === 'code' || token.kind === 'url') return token.text;
    return plainText(inlineTokens(token.text));
  }).join('');
}

const bareAddress = (value: string) => value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '');

/**
 * The host to show after a link, or '' when its text is the address itself
 * and that address reads as what it is: no user name in front of the host,
 * no letters from other alphabets in it.
 */
function hostToShow(label: string, href: string): string {
  const url = new URL(href);
  const misleading = url.username !== '' || url.password !== ''
    || url.hostname.split('.').some((part) => part.startsWith('xn--'));
  return misleading || bareAddress(label) !== bareAddress(href) ? url.host : '';
}

/**
 * A link, isolated so that the direction of the text around it can't reorder
 * it. `after` is the text that follows: a plugin that already writes the
 * host there, isolated left to right, doesn't get it a second time.
 */
function KitMdLink({ href, label, after, children }: { href: string; label: string; after: string; children: React.ReactNode }) {
  if (!isOpenableHref(href)) return <>{children}</>;
  const host = hostToShow(label, href);
  return (
    <bdi>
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
      {host && !after.startsWith(` \u2066(${host})\u2069`) && (
        <> <bdi dir="ltr" className="text-muted-foreground [overflow-wrap:anywhere]">({host})</bdi></>
      )}
    </bdi>
  );
}

/** Inline text with its marks as React elements. Exported for tests. */
export function renderInline(text: string, keyBase = 'i', inLink = false): React.ReactNode[] {
  let n = 0;
  const tokens = inlineTokens(text);
  return tokens.map((token, i) => {
    if (token.kind === 'text') return token.text;
    const next = tokens[i + 1];
    const after = next?.kind === 'text' ? next.text : '';
    const key = `${keyBase}-${n++}`;
    switch (token.kind) {
      case 'code':
        return <code key={key} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.8125rem]">{token.text}</code>;
      // No link inside a link: its text keeps only its marks. A link's text
      // drops the characters that change the direction it is read in.
      case 'link': {
        const label = stripBidiControls(token.text);
        const inner = renderInline(label, key, true);
        return inLink
          ? <React.Fragment key={key}>{inner}</React.Fragment>
          : <KitMdLink key={key} href={token.href} label={plainText(inlineTokens(label))} after={after}>{inner}</KitMdLink>;
      }
      case 'url': {
        const shown = stripBidiControls(token.text);
        return inLink ? shown : <KitMdLink key={key} href={token.text} label={shown} after={after}>{shown}</KitMdLink>;
      }
      case 'bold':
        return <strong key={key} className="font-semibold">{renderInline(token.text, key, inLink)}</strong>;
      case 'strike':
        return <del key={key}>{renderInline(token.text, key, inLink)}</del>;
      case 'italic':
        return <em key={key}>{renderInline(token.text, key, inLink)}</em>;
      default:
        return <br key={key} />;
    }
  });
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
              {item.children && <div className="mt-1 space-y-1">{item.children.map((child, c) => <BlockView key={c} block={child} k={`${k}-${i}-c${c}`} />)}</div>}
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
