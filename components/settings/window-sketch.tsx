import { Fragment, type CSSProperties, type ReactNode } from 'react';
import type { Density } from '@/lib/density';
import type { LookPart, ThemeLook } from '@/lib/theme-look';
import type { CardLines, InterfaceLayout, MailLayout } from '@/stores/settings-state';

/*
 * The mail window, drawn small: the theme cards, the interface and mail layouts, and the
 * desktop app's first run share it. Every size is a share of the drawing's width (100 is a
 * window about 1360px wide), so it is the same picture at each size.
 */

export type SketchShell = InterfaceLayout | 'tabs';

/** Which parts the window has and where, by the names of the settings. */
export interface Arrangement {
  shell: SketchShell;
  mailLayout: MailLayout;
  density: Density;
  topBar: boolean;
  statusBar: boolean;
  hideSingleTab: boolean;
  folderHeader: boolean;
  listHeader: boolean;
  listColumns: boolean;
  cardLines: CardLines;
  toolbarPosition: string;
}

const u = (n: number) => `${n}cqw`;
const mix = (colour: string, percent: number, over = 'transparent') => `color-mix(in srgb, var(--color-${colour}) ${percent}%, ${over})`;
const LINE = 'var(--color-border)';
/** Corners at the drawing's size, a little larger than to scale: at a 1px corner nobody sees which theme is round. */
const corner = (radius: string) => (radius.includes('%') ? radius : `calc(${radius} * 0.35)`);

/** Height of a row and what it shows, to scale. */
const ROWS: Record<Density, { row: number; folder: number; avatar: number; lines: 2 | 3 }> = {
  'extra-compact': { row: 3.6, folder: 1.8, avatar: 0, lines: 2 },
  compact: { row: 4.4, folder: 2, avatar: 2, lines: 2 },
  regular: { row: 7.2, folder: 2.4, avatar: 3, lines: 3 },
  'regular-no-avatars': { row: 7.2, folder: 2.4, avatar: 0, lines: 3 },
  comfortable: { row: 9, folder: 2.9, avatar: 3.4, lines: 3 },
};

type RowKind = 'unread' | 'read' | 'open';
const LIST: { kind: RowKind; sender: number; subject: number }[] = [
  { kind: 'unread', sender: 34, subject: 78 },
  { kind: 'open', sender: 46, subject: 66 },
  { kind: 'read', sender: 30, subject: 84 },
  { kind: 'unread', sender: 40, subject: 60 },
  { kind: 'read', sender: 36, subject: 72 },
  { kind: 'read', sender: 48, subject: 58 },
  { kind: 'unread', sender: 32, subject: 80 },
  { kind: 'read', sender: 42, subject: 64 },
  { kind: 'read', sender: 34, subject: 76 },
  { kind: 'read', sender: 44, subject: 62 },
  { kind: 'read', sender: 38, subject: 82 },
  { kind: 'read', sender: 30, subject: 70 },
  { kind: 'read', sender: 46, subject: 74 },
  { kind: 'read', sender: 36, subject: 60 },
];

export function WindowSketch({ look, arrangement, tabs = 1 }: { look: ThemeLook; arrangement: Arrangement; tabs?: number }) {
  const { shell, mailLayout, density, cardLines, listColumns } = arrangement;
  const wide = shell === 'mountain-view';
  const withTabs = shell === 'tabs';
  const topBar = withTabs && arrangement.topBar;
  const statusBar = withTabs && arrangement.statusBar;
  const strip = withTabs && !(arrangement.hideSingleTab && tabs === 1 && (topBar || statusBar));
  const inHeader = arrangement.toolbarPosition === 'header';
  const size = ROWS[density];
  const { parts } = look;

  const ground = (part: LookPart, own: string) => parts[part]?.background ?? own;
  const line = (part: LookPart) => `1px solid ${parts[part]?.line ?? LINE}`;
  const round = (part: LookPart, own = 'var(--radius-md)') => corner(parts[part]?.radius ?? own);
  const barRound = `min(${round('button')}, ${u(0.4)})`;

  const bar = (width: string, colour: string, height = 0.9, style?: CSSProperties) => (
    <div style={{ width, height: u(height), borderRadius: barRound, backgroundColor: colour, flexShrink: 0, ...style }} />
  );
  /** A stand-in for an icon. */
  const dot = (colour: string, side = 1.3) => <div style={{ width: u(side), height: u(side), borderRadius: barRound, backgroundColor: colour, flexShrink: 0 }} />;
  const edge = (part: LookPart) => parts[part]?.edge && (
    <div style={{ position: 'absolute', insetBlock: 0, insetInlineStart: 0, width: u(0.5), backgroundColor: parts[part]!.edge }} />
  );
  const strong = mix('foreground', 80);
  const soft = mix('muted-foreground', 45);
  const faint = mix('muted-foreground', 28);
  const row = (style: CSSProperties, children?: ReactNode, part?: string) => <div data-part={part} style={{ display: 'flex', alignItems: 'center', flexShrink: 0, ...style }}>{children}</div>;
  const button = (width: string, height: number, filled = false) => (
    <div style={{ width, height: u(height), flexShrink: 0, borderRadius: round('button'), ...(filled ? { flex: 1, backgroundColor: 'var(--color-primary)', display: 'grid', placeItems: 'center' } : { border: `1px solid ${mix('foreground', 25)}` }) }}>
      {filled && bar('45%', 'var(--color-primary-foreground)', 0.7)}
    </div>
  );

  const rail = (
    <div data-part="apps" style={{ width: u(5), flexShrink: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: u(1.6), paddingBlock: u(1.2), backgroundColor: ground('rail', 'var(--color-secondary)'), borderInlineEnd: line('rail') }}>
      {!withTabs && !arrangement.folderHeader && <div style={{ width: u(3.2), height: u(3.2), borderRadius: round('button'), backgroundColor: 'var(--color-primary)', flexShrink: 0 }} />}
      <div style={{ position: 'relative', overflow: 'hidden', width: u(3.2), height: u(3.2), flexShrink: 0, display: 'grid', placeItems: 'center', borderRadius: round('railOn'), backgroundColor: ground('railOn', mix('primary', 12)) }}>
        {edge('railOn')}
        {dot('var(--color-primary)')}
      </div>
      {[0, 1, 2].map((i) => <div key={i}>{dot(parts.rail?.background ? mix('muted-foreground', 75) : soft)}</div>)}
    </div>
  );

  const folderRow = (width: number, i: number) => {
    const open = i === 0;
    return (
      <div
        key={i}
        style={{
          position: 'relative', overflow: 'hidden', display: 'flex', alignItems: 'center', flexShrink: 0, gap: u(0.9), height: u(size.folder), paddingInline: u(1.8), marginBottom: u(0.2),
          ...(wide ? { borderStartEndRadius: u(9), borderEndEndRadius: u(9) } : { marginInline: u(0.7), borderRadius: round('folderOn', 'var(--radius-lg)') }),
          backgroundColor: open ? (wide ? 'var(--mv-nav-selected)' : ground('folderOn', mix('primary', 12))) : undefined,
        }}
      >
        {open && !wide && edge('folderOn')}
        {dot(open ? 'var(--color-primary)' : soft, 1.1)}
        {bar(`${width}%`, open ? strong : mix('foreground', 45), 0.8)}
      </div>
    );
  };
  const folders = (
    <div data-part="folders" style={{ width: u(18), flexShrink: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', ...(wide ? {} : { backgroundColor: ground('folders', 'var(--color-secondary)'), borderInlineEnd: line('folders') }) }}>
      {wide && <div style={{ width: u(9), height: u(4), margin: u(1.2), marginTop: u(0.4), flexShrink: 0, borderRadius: u(1.1), backgroundColor: 'var(--mv-compose-bg)' }} />}
      {arrangement.folderHeader && !wide && row({ gap: u(1), padding: u(1) }, <>{dot(soft)}{button('auto', 3, true)}{dot(soft)}</>, 'folder-header')}
      {!arrangement.folderHeader && shell === 'default' && row({ height: u(5.6), gap: u(1.2), paddingInline: u(1.4), marginBottom: u(1.2), borderBottom: line('folders') }, <>
        <div style={{ width: u(3), height: u(3), borderRadius: corner(parts.avatar?.radius ?? '9999px'), backgroundColor: soft }} />
        {bar('45%', strong)}
      </>)}
      {withTabs && !arrangement.folderHeader && <div style={{ height: u(1.2), flexShrink: 0 }} />}
      {[42, 34, 50, 28, 32, 40, 46, 30].map(folderRow)}
    </div>
  );

  const surface: Record<RowKind, string> = wide
    ? { unread: 'var(--mv-row-unread)', read: 'var(--mv-row-read)', open: 'var(--mv-row-read)' }
    : { unread: ground('unread', mix('accent', 30)), read: ground('read', 'var(--color-background)'), open: ground('open', 'var(--color-accent)') };
  const cardPart = { unread: 'cardUnread', read: 'card', open: 'cardOpen' } as const;
  /** The list of a full-width view has a line per message, and no message open. */
  const listRow = ({ kind: own, sender, subject }: (typeof LIST)[number], oneLine: boolean) => {
    const kind = oneLine && mailLayout !== 'horizontal' && mailLayout !== 'wide' && own === 'open' ? 'read' : own;
    const name = kind === 'unread' ? strong : mix('foreground', 55);
    const unreadDot = kind === 'unread' && <div style={{ width: u(0.9), height: u(0.9), borderRadius: corner(parts.avatar?.radius ?? '9999px'), backgroundColor: 'var(--color-unread)', flexShrink: 0 }} />;
    if (cardLines && !wide && !listColumns) {
      const part = cardPart[kind];
      return (
        <div data-part="card" style={{ position: 'relative', flexShrink: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: u(0.8), height: u(cardLines === 3 ? 6 : 4.4), margin: `${u(0.5)} ${u(0.5)} 0`, paddingInline: u(2.2), borderRadius: round(part, '0px'), border: line(part), backgroundColor: ground(part, surface[kind]) }}>
          <div style={{ position: 'absolute', insetInlineStart: u(0.7), top: u(1.1) }}>{unreadDot}</div>
          {row({ justifyContent: 'space-between' }, <>{bar(`${sender}%`, name)}{bar('16%', soft, 0.7)}</>)}
          {bar(`${subject}%`, name)}
          {cardLines === 3 && <div style={{ height: u(0.8) }} />}
        </div>
      );
    }
    if (oneLine || listColumns) {
      return row({ height: u(Math.min(size.row, 4)), gap: u(1.2), paddingInline: u(1.4), borderBottom: line('read'), backgroundColor: surface[kind] }, <>
        <div style={{ width: u(0.9), flexShrink: 0 }}>{unreadDot}</div>
        <div style={{ width: '20%', flexShrink: 0 }}>{bar(`${sender * 1.7}%`, name)}</div>
        {bar(`${subject * 0.7}%`, mix('foreground', kind === 'unread' ? 65 : 40))}
        {bar('7%', soft, 0.7, { marginInlineStart: 'auto' })}
      </>);
    }
    return (
      <div style={{ position: 'relative', flexShrink: 0, display: 'flex', alignItems: 'center', gap: u(1.1), height: u(size.row), paddingInline: u(2), borderBottom: line('read'), backgroundColor: surface[kind] }}>
        {kind === 'open' && edge('open')}
        <div style={{ position: 'absolute', insetInlineStart: u(0.7) }}>{unreadDot}</div>
        {size.avatar > 0 && <div style={{ width: u(size.avatar), height: u(size.avatar), flexShrink: 0, borderRadius: corner(parts.avatar?.radius ?? '9999px'), backgroundColor: soft }} />}
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: u(0.8) }}>
          {row({ justifyContent: 'space-between' }, <>{bar(`${sender}%`, name)}{bar('14%', soft, 0.7)}</>)}
          {bar(`${subject}%`, name)}
          {size.lines === 3 && bar('88%', faint)}
        </div>
      </div>
    );
  };
  const list = (oneLine: boolean, style: CSSProperties) => (
    <div data-part="list" style={{ position: 'relative', display: 'flex', flexDirection: 'column', overflow: 'hidden', backgroundColor: 'var(--color-background)', ...style }}>
      {arrangement.listHeader && !wide && row({ height: u(4), gap: u(1), paddingInline: u(1.2), backgroundColor: ground('listHeader', 'var(--color-background)'), borderBottom: line('listHeader') }, <>{bar('18%', strong, 1.1)}{bar('14%', soft)}{bar('16%', soft, 0.9, { marginInlineStart: 'auto' })}</>, 'list-header')}
      {!wide && !topBar && row({ height: u(5.6), gap: u(1), paddingInline: u(1.4), borderBottom: line('listHeader') }, <>
        {dot(soft)}
        <div style={{ flex: 1, height: u(3), borderRadius: round('search'), border: line('search') }} />
        {dot(soft)}
      </>, 'search')}
      {listColumns && row({ height: u(2.4), gap: u(6), paddingInline: u(3.4), backgroundColor: ground('tableHeader', mix('muted', 40)), borderBottom: line('tableHeader') }, <>{bar('12%', soft, 0.7)}{bar('16%', soft, 0.7)}</>, 'table-header')}
      {LIST.map((entry, i) => <Fragment key={i}>{listRow(entry, oneLine)}</Fragment>)}
      {withTabs && !arrangement.folderHeader && <div style={{ position: 'absolute', insetInlineEnd: u(1.2), bottom: u(1.4), width: u(3.6), height: u(3.6), borderRadius: corner(parts.avatar?.radius ?? '9999px'), backgroundColor: 'var(--color-primary)' }} />}
    </div>
  );

  const buttons = (
    <>
      {[0, 1, 2].map((i) => <div key={i}>{button(u(inHeader ? 5 : 4), inHeader ? 2 : 2.4)}</div>)}
    </>
  );
  const reader = (
    <div data-part="reader" style={{ flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', backgroundColor: 'var(--color-background)' }}>
      {!inHeader && row({ height: u(5.6), gap: u(0.9), paddingInline: u(1.8), borderBottom: line('readerHead') }, buttons)}
      <div style={{ flexShrink: 0, display: 'flex', flexDirection: 'column', gap: u(1.2), padding: u(1.8), backgroundColor: ground('readerHead', 'var(--color-background)'), borderBottom: line('readerHead') }}>
        {row({ gap: u(1.2) }, <>
          <div style={{ width: u(3), height: u(3), flexShrink: 0, borderRadius: corner(parts.avatar?.radius ?? '9999px'), backgroundColor: soft }} />
          {bar('26%', mix('foreground', 60))}
          {inHeader && <div style={{ display: 'flex', gap: u(0.6), marginInlineStart: 'auto' }}>{buttons}</div>}
        </>)}
        {bar('58%', strong, 1.2)}
      </div>
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: u(1.3), padding: u(1.8), backgroundColor: ground('readerBody', mix('muted', 30)) }}>
        {['92%', '84%', '88%', '52%'].map((width) => <div key={width}>{bar(width, faint)}</div>)}
      </div>
    </div>
  );

  const mail = mailLayout === 'split'
    ? <>{folders}{list(false, { width: u(wide ? 34 : 29), flexShrink: 0, borderInlineEnd: line('listHeader') })}{reader}</>
    : mailLayout === 'horizontal'
      ? <>{folders}<div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>{list(true, { height: u(22), flexShrink: 0, borderBottom: line('listHeader') })}{reader}</div></>
      : <>{folders}{list(true, { flex: 1, minWidth: 0 })}</>;

  const screen: CSSProperties = { display: 'flex', flex: 1, minHeight: 0, minWidth: 0 };
  let content: ReactNode;
  if (wide) {
    content = (
      <>
        {row({ height: u(5.6), gap: u(1.4), paddingInline: u(1.6) }, <>
          {dot(soft)}
          {bar('11%', mix('foreground', 60))}
          <div style={{ width: '48%', height: u(3.6), marginInlineStart: u(2.6), borderRadius: u(0.8), backgroundColor: 'var(--mv-search-bg)' }} />
          <div style={{ marginInlineStart: 'auto' }}>{dot(soft)}</div>
          <div style={{ width: u(2.6), height: u(2.6), borderRadius: corner(parts.avatar?.radius ?? '9999px'), backgroundColor: 'var(--color-primary)' }} />
        </>, 'search')}
        <div style={screen}>
          {folders}
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', borderStartStartRadius: u(1.4), borderStartEndRadius: u(1.4), backgroundColor: 'var(--color-background)' }}>
            {row({ height: u(3.6), gap: u(1.6), paddingInline: u(1.4), borderBottom: `1px solid ${LINE}` }, <>{dot(soft)}{dot(soft)}{dot(soft)}</>)}
            <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>{mailLayout === 'split' ? <>{list(false, { width: u(34), flexShrink: 0 })}{reader}</> : list(true, { flex: 1 })}</div>
          </div>
          <div data-part="apps" style={{ width: u(4), flexShrink: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: u(2), paddingTop: u(1.4) }}>
            {[0, 1, 2].map((i) => <div key={i}>{dot(soft)}</div>)}
          </div>
        </div>
      </>
    );
  } else {
    content = (
      <>
        {/* One row across the whole window, the rail below it: the bar with the search, else the tabs. */}
        {topBar && row({ height: u(4.2), justifyContent: 'center', position: 'relative', backgroundColor: ground('topBar', 'var(--color-secondary)'), borderBottom: line('topBar') }, <>
          <div style={{ width: '34%', height: u(2.6), borderRadius: round('topSearch'), backgroundColor: ground('topSearch', 'var(--color-background)'), border: `1px solid ${mix('foreground', 25)}` }} />
          <div style={{ position: 'absolute', insetInlineEnd: u(1.4) }}>{dot(soft)}</div>
        </>, 'top-bar')}
        {strip && row({ height: u(3.6), alignItems: 'stretch', paddingInlineStart: u(5), backgroundColor: ground('strip', 'var(--color-secondary)'), borderBottom: line('strip') }, Array.from({ length: tabs }, (_, i) => (
          <div key={i} style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: u(0.9), width: u(15), paddingInline: u(1.3), borderInlineEnd: line('strip'), backgroundColor: i === 0 ? ground('tabOn', 'var(--color-background)') : undefined }}>
            {i === 0 && <div style={{ position: 'absolute', insetInline: 0, top: 0, height: u(0.4), backgroundColor: 'var(--color-primary)' }} />}
            {dot(soft, 1.1)}
            {bar(['30%', '58%', '46%'][i % 3], i === 0 ? strong : mix('foreground', 40), 0.8)}
          </div>
        )), 'tabs')}
        <div style={screen}>
          {rail}
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
            {mailLayout === 'wide'
              ? <><div style={{ display: 'flex', height: u(26), flexShrink: 0, overflow: 'hidden', borderBottom: line('listHeader') }}>{mail}</div>{reader}</>
              : <div style={screen}>{mail}</div>}
            {statusBar && row({ height: u(2.4), gap: u(1), justifyContent: 'flex-end', paddingInline: u(1.4), backgroundColor: ground('statusBar', 'var(--color-secondary)'), borderTop: line('statusBar') }, bar('8%', soft, 0.7), 'status-bar')}
          </div>
        </div>
      </>
    );
  }

  return (
    <div data-shell={shell} data-mail={mailLayout} style={{ ...look.tokens, containerType: 'inline-size', width: '100%', height: '100%', overflow: 'hidden' }}>
      <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', backgroundColor: wide ? 'var(--mv-canvas)' : 'var(--color-background)' }}>
        {content}
      </div>
    </div>
  );
}
