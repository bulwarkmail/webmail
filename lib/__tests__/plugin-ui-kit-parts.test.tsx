import React from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The kit's newer parts and the polish of the old ones: touch targets that
// follow Large targets, rows that follow the density, the flat Card, Badge
// and InfoBar, the empty, loading and error states, and Menu, Tooltip,
// Skeleton, SectionHeader, TagInput, FileButton, ColorSwatchPicker,
// ChatInput, DateField, TimeField and Markdown.

const kit = await import('../plugin-sandbox/ui-kit');
const bridge = await import('../plugin-sandbox/ui-kit/floating-dropdown-bridge');
const { KEYWORD_PALETTE, KEYWORD_PALETTE_ROWS } = await import('@/stores/settings-keywords');

const ROOT = path.resolve(__dirname, '../..');
const g = globalThis as unknown as { __PLUGIN_LOCALE__?: string; __PLUGIN_REGIONAL__?: unknown };

afterEach(() => {
  g.__PLUGIN_LOCALE__ = undefined;
  g.__PLUGIN_REGIONAL__ = undefined;
  bridge.initFloatingDropdownBridge(null as never, () => false);
  bridge.initKitLinkOpener(null);
});

/** The kit's CSS as the sandbox build makes it. */
let kitCss: string | null = null;
async function builtKitCss(): Promise<string> {
  if (kitCss) return kitCss;
  const postcss = (await import('postcss')).default;
  const tailwind = (await import('@tailwindcss/postcss')).default;
  const file = path.join(ROOT, 'app/(sandbox)/plugin-kit.css');
  kitCss = (await postcss([tailwind({ base: ROOT })]).process(readFileSync(file, 'utf8'), { from: file })).css;
  return kitCss;
}

/** The rules the compiled CSS has for a utility class, with the at-rules and selectors around them. */
function rulesFor(css: string, cls: string): string {
  const escaped = cls.replace(/[:[\]()/.%]/g, (c) => `\\${c}`);
  const out: string[] = [];
  let i = css.indexOf(`.${escaped}`);
  while (i >= 0) {
    out.push(css.slice(Math.max(0, i - 200), i + 300));
    i = css.indexOf(`.${escaped}`, i + 1);
  }
  return out.join('\n');
}

describe('touch targets', () => {
  it('gives every small control a 44 px hit area on touch screens and with Large targets on', async () => {
    const css = await builtKitCss();
    // The hit area is a ::after at least 44 px (2.75rem) wide and high, under
    // both conditions: a coarse pointer, and the frame's data-large-targets="on".
    const minH = rulesFor(css, 'large-targets:after:min-h-11');
    expect(minH).toMatch(/pointer:\s*coarse/);
    expect(minH).toMatch(/\[data-large-targets="?on"?\]/);
    expect(minH).toMatch(/min-height:\s*calc\(var\(--spacing\)\s*\*\s*11\)/);

    const ui = render(<>
      <kit.Checkbox checked={false} ariaLabel="Remember" />
      <kit.Switch checked={false} label="On" />
      <kit.Segmented value="a" options={[{ value: 'a', label: 'A' }]} label="Pick" />
      <kit.RowAction icon="trash" label="Delete" />
      <kit.Chip label="file.pdf" onRemove={() => {}} />
      <kit.BarButton>Load</kit.BarButton>
      <kit.LinkButton>Add</kit.LinkButton>
      <kit.Link href="https://example.org">Site</kit.Link>
      <kit.Combobox options={[]} value="x" />
    </>);
    const controls = [
      screen.getByRole('checkbox', { name: 'Remember' }),
      screen.getByRole('switch', { name: 'On' }),
      screen.getByRole('radio', { name: 'A' }),
      screen.getByRole('button', { name: 'Delete' }),
      screen.getByRole('button', { name: 'Remove file.pdf' }),
      screen.getByRole('button', { name: 'Load' }),
      screen.getByRole('button', { name: 'Add' }),
      screen.getByRole('link', { name: 'Site' }),
      screen.getByRole('button', { name: 'Clear' }),
    ];
    for (const el of controls) expect(el.className, el.outerHTML.slice(0, 80)).toContain('large-targets:after:min-h-11');
    ui.unmount();

    // Fields and tabs grow instead.
    render(<>
      <kit.SearchInput value="" onChange={() => {}} label="Find" />
      <kit.Tabs value="a" tabs={[{ id: 'a', label: 'All' }]} onChange={() => {}} />
      <kit.Select options={[{ value: 'a', label: 'A' }]} aria-label="Sort" />
    </>);
    expect(screen.getByRole('searchbox').className).toContain('large-targets:h-11');
    expect(screen.getByRole('tab').className).toContain('large-targets:min-h-11');
    expect(screen.getByRole('combobox', { name: 'Sort' }).className).toContain('large-targets:min-h-11');
    expect(rulesFor(css, 'large-targets:h-11')).toMatch(/\[data-large-targets="?on"?\]/);
  }, 60_000);

  it('shows a row action on hover in a list row, and always on touch or when the row is selected', () => {
    render(<>
      <kit.ListRow title="a.pdf" actions={<kit.RowAction icon="trash" label="Delete a" />} />
      <kit.ListRow title="b.pdf" selected actions={<kit.RowAction icon="trash" label="Delete b" />} />
      <kit.RowAction icon="trash" label="Delete alone" />
    </>);
    const inRow = screen.getByRole('button', { name: 'Delete a' }).className;
    expect(inRow).toContain('opacity-0');
    expect(inRow).toContain('group-hover:opacity-100');
    expect(inRow).toContain('group-focus-within:opacity-100');
    expect(inRow).toContain('large-targets:opacity-100');
    expect(screen.getByRole('button', { name: 'Delete b' }).className).not.toContain('opacity-0');
    expect(screen.getByRole('button', { name: 'Delete alone' }).className).not.toContain('opacity-0');
  });
});

describe('Row', () => {
  it('lines fields up at the top when they share a row, so a hint or an error under one doesn\'t move the other', () => {
    const { container } = render(<>
      <kit.Row fill><kit.Field label="A" error="Wrong"><kit.Input /></kit.Field><kit.Field label="B"><kit.Input /></kit.Field></kit.Row>
      <kit.Row><kit.Button>X</kit.Button></kit.Row>
    </>);
    const [fill, plain] = Array.from(container.children) as HTMLElement[];
    expect(fill.className).toContain('items-start');
    expect(plain.className).toContain('items-center');
  });
});

describe('density', () => {
  it('sizes list rows from the density and the touch row height, not a fixed 40 px', () => {
    render(<>
      <kit.ListRow title="One line" />
      <kit.ListRow title="Two" subtitle="lines" />
    </>);
    const [one, two] = screen.getAllByRole('listitem');
    expect(one.className).not.toMatch(/(^|\s)h-10(\s|$)/);
    expect(one.style.minHeight).toContain('var(--density-item-py');
    expect(one.style.minHeight).toContain('var(--touch-row-min-h');
    expect(two.style.minHeight).toContain('2.25rem');
    expect(two.className).not.toContain('min-h-[52px]');
  });
});

describe('flat forms of Card, Badge and InfoBar', () => {
  it('draws Card without a box and still takes padded', () => {
    const { container } = render(<kit.Card title="Boards" padded actions={<kit.Button>Add</kit.Button>}>Body</kit.Card>);
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).not.toMatch(/(^|\s)border(\s|$)/);
    expect(root.className).not.toContain('rounded');
    expect(container.querySelector('.bg-muted\\/30')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Boards' })).toBeTruthy();
    expect(screen.getByText('Body')).toBeTruthy();
  });

  it('draws a Badge as small text with a tone dot, or the icon given, not a pill', () => {
    const { container } = render(<>
      <kit.Badge tone="success">Sent</kit.Badge>
      <kit.Badge>Draft</kit.Badge>
      <kit.Badge tone="danger" icon="alert-triangle">Overdue</kit.Badge>
    </>);
    const [sent, draft, overdue] = Array.from(container.children) as HTMLElement[];
    for (const b of [sent, draft, overdue]) {
      expect(b.className).not.toContain('rounded-full');
      expect(b.className).not.toMatch(/(^|\s)bg-/);
    }
    expect(sent.querySelector('[aria-hidden="true"]')!.className).toContain('bg-success');
    expect(draft.querySelector('span[aria-hidden="true"]')).toBeNull();
    expect(overdue.querySelector('svg')!.getAttribute('class')).toContain('text-destructive');
  });

  it('puts an InfoBar eyebrow on the line instead of a label above it', () => {
    const { container } = render(<kit.InfoBar icon="file" eyebrow="Invoice" title="ACME GmbH, 120 €" />);
    expect(container.querySelector('.text-\\[0\\.6875rem\\]')).toBeNull();
    const line = screen.getByText('ACME GmbH, 120 €', { exact: false });
    expect(line.textContent).toBe('Invoice ACME GmbH, 120 €');
  });

  it('keeps line breaks with Text preLine', () => {
    render(<kit.Text preLine>{'Line one\nLine two'}</kit.Text>);
    expect(screen.getByText(/Line one/).className).toContain('whitespace-pre-line');
  });
});

describe('empty, loading and error states', () => {
  it('takes 18rem only where the frame is a page', async () => {
    const { container } = render(<kit.EmptyState title="Nothing yet" />);
    const cls = (container.firstElementChild as HTMLElement).className;
    expect(cls).not.toMatch(/(^|\s)min-h-\[18rem\]/);
    expect(cls).toContain('[:root[data-kit-room=page]_&]:min-h-[18rem]');
    const css = await builtKitCss();
    expect(css).toMatch(/:root\[data-kit-room=page\][^{]*\{[^}]*min-height:\s*18rem/);
  }, 60_000);

  it('says what failed and offers Try again in the app language', () => {
    g.__PLUGIN_LOCALE__ = 'de';
    const onRetry = vi.fn();
    render(<kit.ErrorState title="Boards could not load" description="Trello did not answer." onRetry={onRetry} />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Boards could not load');
    expect(alert).toHaveTextContent('Trello did not answer.');
    fireEvent.click(screen.getByRole('button', { name: 'Erneut versuchen' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    // No icon in a disc.
    expect(alert.querySelector('.rounded-full')).toBeNull();
  });

  it('names a spinner without a label "Loading" in the app language', () => {
    g.__PLUGIN_LOCALE__ = 'fr';
    render(<kit.Loading />);
    expect(screen.getByRole('status')).toHaveTextContent('Chargement');
  });

  it('says "No results" in the app language in the Combobox', () => {
    g.__PLUGIN_LOCALE__ = 'de';
    render(<kit.Combobox options={[{ value: 'a', label: 'Apple' }]} />);
    const input = screen.getByRole('combobox');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'zzz' } });
    expect(screen.getByText('Keine Treffer')).toBeTruthy();
  });
});

describe('Link', () => {
  it('opens web links through the host and shows other addresses as text', () => {
    const open = vi.fn();
    bridge.initKitLinkOpener(open);
    render(<>
      <kit.Link href="https://example.org/a">Site</kit.Link>
      <kit.Link href="javascript:alert(1)">Bad</kit.Link>
    </>);
    const ev = fireEvent.click(screen.getByRole('link', { name: 'Site' }));
    expect(ev).toBe(false);
    expect(open).toHaveBeenCalledWith('https://example.org/a');
    expect(screen.queryByRole('link', { name: 'Bad' })).toBeNull();
    expect(screen.getByText('Bad').tagName).toBe('SPAN');
  });

  it('draws the common action icons at once, without loading every icon', () => {
    // Through the full set, the first render is a blank <svg> until 2.6 MB of icons load.
    const { container } = render(<>
      <kit.Icon name="trash" /><kit.Icon name="Trash2" /><kit.Icon name="plus" /><kit.Icon name="dots-vertical" /><kit.Icon name="download" />
    </>);
    const classes = Array.from(container.querySelectorAll('svg')).map((s) => s.getAttribute('class') ?? '');
    expect(classes.map((c) => /tabler-icon-([a-z-]+)/.exec(c)?.[1])).toEqual(['trash', 'trash', 'plus', 'dots-vertical', 'download']);
  });

  it('mirrors arrows and chevrons in a right-to-left language', () => {
    const { container } = render(<><kit.Icon name="arrow-left" /><kit.Icon name="trash" /></>);
    const [arrow, trash] = Array.from(container.querySelectorAll('svg'));
    expect(arrow.getAttribute('class')).toContain('rtl:-scale-x-100');
    expect(trash.getAttribute('class')).not.toContain('rtl:-scale-x-100');
  });
});

describe('Menu', () => {
  const items = (spy = vi.fn()) => [
    { kind: 'header' as const, label: 'Sort' },
    { id: 'new', label: 'Newest first', kind: 'radio' as const, checked: true },
    { id: 'old', label: 'Oldest first', kind: 'radio' as const },
    { kind: 'separator' as const },
    { id: 'rename', label: 'Rename', icon: 'pencil', onSelect: spy },
    { id: 'off', label: 'Archive', disabled: true },
    { id: 'del', label: 'Delete', icon: 'trash', danger: true },
  ];

  it('opens from its button, moves with the keys, runs the item and gives the focus back on Escape', () => {
    const onRename = vi.fn();
    const onSelect = vi.fn();
    render(<kit.Menu label="Board actions" items={items(onRename)} onSelect={onSelect} />);
    const button = screen.getByRole('button', { name: 'Board actions' });
    expect(button).toHaveAttribute('aria-haspopup', 'menu');
    fireEvent.click(button);
    const menu = screen.getByRole('menu', { name: 'Board actions' });
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: 'Newest first' }));
    expect(screen.getByRole('menuitemradio', { name: 'Newest first' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('menuitem', { name: 'Archive' })).toBeDisabled();
    expect(menu.querySelector('[role="separator"]')).not.toBeNull();
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Rename' }));
    // Disabled rows are skipped.
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Delete' }));
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);

    fireEvent.click(button);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    expect(onRename).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('rename');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('names its button "More" in the app language when no label is given', () => {
    g.__PLUGIN_LOCALE__ = 'de';
    render(<kit.Menu items={[{ id: 'a', label: 'A' }]} />);
    expect(screen.getByRole('button', { name: 'Mehr' })).toBeTruthy();
  });

  it('in a frame, hands only text, icon names and flags to the host and runs the item the host reports', () => {
    const sent: Record<string, unknown>[] = [];
    bridge.initFloatingDropdownBridge((msg) => sent.push(msg), () => true);
    const onRename = vi.fn();
    const { unmount } = render(<kit.Menu label="Board actions" items={items(onRename)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Board actions' }));
    // Not drawn in the frame.
    expect(screen.queryByRole('menu')).toBeNull();
    const open = sent.find((m) => m.type === 'floating-menu-open') as { id: string; items: Record<string, unknown>[]; label: string; align: string };
    expect(open.label).toBe('Board actions');
    expect(open.align).toBe('end');
    expect(open.items.map((i) => i.id)).toEqual(['i0', 'new', 'old', 'i3', 'rename', 'off', 'del']);
    expect(open.items[4]).toEqual({ id: 'rename', kind: 'item', label: 'Rename', icon: 'pencil' });
    expect(JSON.stringify(open.items)).not.toContain('onSelect');
    act(() => bridge.dispatchFloatingMenuEvent(open.id, { type: 'select', itemId: 'rename' }));
    expect(onRename).toHaveBeenCalledTimes(1);
    expect(sent.some((m) => m.type === 'floating-menu-close' && m.id === open.id)).toBe(true);

    // A disabled item the host reports anyway does nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Board actions' }));
    const second = [...sent].reverse().find((m) => m.type === 'floating-menu-open') as { id: string };
    act(() => bridge.dispatchFloatingMenuEvent(second.id, { type: 'select', itemId: 'off' }));
    expect(screen.getByRole('button', { name: 'Board actions' })).toHaveAttribute('aria-expanded', 'true');
    act(() => bridge.dispatchFloatingMenuEvent(second.id, { type: 'dismiss' }));
    expect(screen.getByRole('button', { name: 'Board actions' })).toHaveAttribute('aria-expanded', 'false');
    unmount();
  });
});

describe('Tooltip, Skeleton and SectionHeader', () => {
  it('puts the hint in the title of the element it wraps', () => {
    render(<kit.Tooltip text="Opens in Trello"><kit.Button>Open</kit.Button></kit.Tooltip>);
    expect(screen.getByRole('button', { name: 'Open' })).toHaveAttribute('title', 'Opens in Trello');
  });

  it('draws skeleton lines, busy and announced once', () => {
    g.__PLUGIN_LOCALE__ = 'de';
    const { container } = render(<kit.Skeleton lines={3} />);
    expect(container.querySelectorAll('.bk-sk')).toHaveLength(3);
    expect(container.firstElementChild).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('Wird geladen');
  });

  it('folds its children away and says so', () => {
    render(<kit.SectionHeader title="Done" detail={3} foldable actions={<kit.RowAction icon="plus" label="Add" />}><p>Task one</p></kit.SectionHeader>);
    const toggle = screen.getByRole('button', { name: /Done/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Task one')).toBeTruthy();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Task one')).toBeNull();
    expect(screen.getByRole('button', { name: 'Add' })).toBeTruthy();
  });
});

describe('TagInput', () => {
  function Harness({ validate }: { validate?: (v: string) => string | null }) {
    const [value, setValue] = React.useState<string[]>(['a.example']);
    return <kit.TagInput value={value} onChange={setValue} label="Trusted domains" normalize={(v) => v.toLowerCase()} validate={validate} />;
  }

  it('adds on Enter, comma and paste, drops duplicates, removes with Backspace', () => {
    render(<Harness />);
    const input = screen.getByRole('textbox', { name: 'Trusted domains' });
    fireEvent.change(input, { target: { value: 'B.example' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByText('b.example')).toBeTruthy();
    fireEvent.change(input, { target: { value: 'c.example,' } });
    expect(screen.getByText('c.example')).toBeTruthy();
    fireEvent.paste(input, { clipboardData: { getData: () => 'd.example; a.example\ne.example' } });
    expect(['a.example', 'b.example', 'c.example', 'd.example', 'e.example'].every((d) => screen.queryByText(d))).toBe(true);
    expect(screen.getAllByText('a.example')).toHaveLength(1);
    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(screen.queryByText('e.example')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove a.example' }));
    expect(screen.queryByText('a.example')).toBeNull();
  });

  it('says why an entry is refused and keeps it in the field', () => {
    render(<Harness validate={(v) => (v.includes('.') ? null : 'Enter a domain like example.org')} />);
    const input = screen.getByRole('textbox', { name: 'Trusted domains' });
    fireEvent.change(input, { target: { value: 'nodot' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a domain like example.org');
    expect(input).toHaveValue('nodot');
    expect(input).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('TagInput is the app\'s own tag field', () => {
  it('draws the same field as the plugin settings page, with the kit\'s message under it', async () => {
    const { TagInput: AppTagInput } = await import('@/components/ui/tag-input');
    const kitField = render(<kit.TagInput value={['a.example']} onChange={() => {}} label="Domains" id="f" />).container;
    const appField = render(<AppTagInput value={['a.example']} onChange={() => {}} aria-label="Domains" id="f" removeLabel={(e) => `Remove ${e}`} />).container;
    const field = (root: HTMLElement) => root.querySelector('input')!.parentElement!.outerHTML;
    expect(field(kitField)).toBe(field(appField));
  });

  it('stops at max entries', () => {
    function Harness() {
      const [value, setValue] = React.useState<string[]>(['a']);
      return <kit.TagInput value={value} onChange={setValue} label="Words" max={2} />;
    }
    render(<Harness />);
    fireEvent.paste(screen.getByRole('textbox', { name: 'Words' }), { clipboardData: { getData: () => 'b, c, d' } });
    expect(screen.queryByText('b')).toBeTruthy();
    expect(screen.queryByText('c')).toBeNull();
  });
});

describe('Text: warning tone and inline form', () => {
  it('puts a part of a line in a span, so one line mixes weights and tones', async () => {
    const { container } = render(<kit.Text>Sent <kit.Text inline weight="medium" tone="warning">23:40</kit.Text> their time</kit.Text>);
    const outer = container.firstElementChild!;
    expect(outer.tagName).toBe('P');
    const inner = outer.querySelector('span')!;
    expect(inner.textContent).toBe('23:40');
    expect(inner.className).toContain('text-warning');
    expect(rulesFor(await builtKitCss(), 'text-warning')).toContain('--color-warning');
  });
});

describe('ListRow icon', () => {
  it('takes a string as an icon name, a file name under fileName, and a name with a dot as a file name still', () => {
    const fileIcon = (row: HTMLElement) => row.querySelector('span.inline-flex[aria-hidden="true"]');
    const named = render(<kit.List><kit.ListRow title="Standup" icon="calendar" /></kit.List>).container;
    expect(fileIcon(named)).toBeNull();
    expect(named.querySelector('svg')).toBeTruthy();
    const byProp = render(<kit.List><kit.ListRow title="Report" fileName="report.pdf" /></kit.List>).container;
    expect(fileIcon(byProp)).toBeTruthy();
    const legacy = render(<kit.List><kit.ListRow title="Report" icon="report.pdf" /></kit.List>).container;
    expect(fileIcon(legacy)).toBeTruthy();
    const folder = render(<kit.List><kit.ListRow title="Invoices" icon="folder" folder /></kit.List>).container;
    expect(fileIcon(folder)).toBeTruthy();
  });
});

describe('FileButton', () => {
  it('hands the picked files over', () => {
    const onFiles = vi.fn();
    const { container } = render(<kit.FileButton onFiles={onFiles} accept=".pdf" multiple />);
    expect(screen.getByRole('button', { name: 'Choose file' })).toBeTruthy();
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.accept).toBe('.pdf');
    expect(input.multiple).toBe(true);
    const file = new File(['x'], 'a.pdf', { type: 'application/pdf' });
    fireEvent.change(input, { target: { files: [file] } });
    expect(onFiles).toHaveBeenCalledWith([file]);
  });
});

describe('ColorSwatchPicker', () => {
  it('offers the tag colours in the order and colours of the tag settings', async () => {
    const onChange = vi.fn();
    const { container } = render(<kit.ColorSwatchPicker value="blue" onChange={onChange} label="Colour" />);
    await screen.findByRole('radiogroup', { name: 'Colour' });
    const swatches = Array.from(container.querySelectorAll<HTMLElement>('[data-color]'));
    expect(swatches.map((s) => s.dataset.color)).toEqual(KEYWORD_PALETTE_ROWS.flat());
    for (const s of swatches) expect(s.className).toContain(KEYWORD_PALETTE[s.dataset.color!].dot);
    expect(screen.getByRole('radio', { name: 'Blue' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Red, light' })).toHaveAttribute('tabindex', '-1');
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Blue' }), { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith('indigo');
    fireEvent.click(screen.getByRole('radio', { name: 'Green, dark' }));
    expect(onChange).toHaveBeenLastCalledWith('green-dark');
  });
});

describe('ChatInput', () => {
  function Harness({ onSend, busy = false }: { onSend: (v: string) => void; busy?: boolean }) {
    const [value, setValue] = React.useState('');
    return <kit.ChatInput value={value} onChange={setValue} onSend={(v) => { onSend(v); setValue(''); }} busy={busy} label="Ask" />;
  }

  it('sends on Enter, adds a line on Shift+Enter, and not while busy', () => {
    const onSend = vi.fn();
    const { rerender } = render(<Harness onSend={onSend} />);
    const box = screen.getByRole('textbox', { name: 'Ask' });
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    fireEvent.change(box, { target: { value: 'Hello' } });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledWith('Hello');
    rerender(<Harness onSend={onSend} busy />);
    fireEvent.change(box, { target: { value: 'Again' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('lets the plugin take a key first: a prevented Enter (a picked suggestion) does not send', () => {
    const onSend = vi.fn();
    const seen: string[] = [];
    render(
      <kit.ChatInput
        value="/sum" onChange={() => {}} onSend={onSend} label="Ask"
        onKeyDown={(e) => { seen.push(e.key); if (e.key === 'Enter') e.preventDefault(); }}
        fieldProps={{ 'aria-activedescendant': 'opt-1', 'aria-controls': 'list', title: 'Enter sends', onClick: 'x', style: 'color:red' }}
      />,
    );
    const box = screen.getByRole('textbox', { name: 'Ask' });
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(seen).toEqual(['ArrowDown', 'Enter']);
    expect(onSend).not.toHaveBeenCalled();
    // aria, data and title reach the field; nothing else does.
    expect(box.getAttribute('aria-activedescendant')).toBe('opt-1');
    expect(box.getAttribute('aria-controls')).toBe('list');
    expect(box.getAttribute('title')).toBe('Enter sends');
    expect(box.getAttribute('style') ?? '').not.toContain('red');
  });

  it('turns the send button into Stop while busy when the plugin can stop', () => {
    const onStop = vi.fn();
    const { rerender } = render(<kit.ChatInput value="" onChange={() => {}} onSend={() => {}} busy onStop={onStop} label="Ask" />);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    rerender(<kit.ChatInput value="" onChange={() => {}} onSend={() => {}} onStop={onStop} label="Ask" />);
    expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy();
    g.__PLUGIN_LOCALE__ = 'de';
    rerender(<kit.ChatInput value="" onChange={() => {}} onSend={() => {}} busy onStop={onStop} label="Ask" />);
    expect(screen.getByRole('button', { name: 'Stopp' })).toBeTruthy();
  });

  it('is as high as its placeholder while empty, so a long one wraps instead of being cut', () => {
    // jsdom has no layout: scrollHeight follows the text the field holds.
    const desc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'scrollHeight');
    Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLTextAreaElement) { return this.value.length > 20 ? 60 : 20; },
    });
    try {
      render(<kit.ChatInput value="" onChange={() => {}} onSend={() => {}} label="Ask" placeholder="Fragen Sie etwas zu dieser Nachricht oder zu Ihrem Postfach" />);
      const box = screen.getByRole('textbox', { name: 'Ask' }) as HTMLTextAreaElement;
      expect(box.style.height).toBe('60px');
      expect(box.value).toBe('');
    } finally {
      if (desc) Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', desc);
    }
  });
});

describe('DateField and TimeField', () => {
  it('reads and writes dates in the user\'s format and picks from a month grid', async () => {
    g.__PLUGIN_REGIONAL__ = { locale: 'de', dateLocale: 'de', hour12: false, firstDayOfWeek: 1, timeZone: 'UTC' };
    g.__PLUGIN_LOCALE__ = 'de';
    const onChange = vi.fn();
    render(<kit.DateField value="2026-11-05" onChange={onChange} ariaLabel="Due" />);
    const input = await screen.findByRole('textbox', { name: 'Due' });
    expect(input).toHaveValue('05.11.2026');
    fireEvent.change(input, { target: { value: '24.12.2026' } });
    expect(onChange).toHaveBeenLastCalledWith('2026-12-24');
    fireEvent.change(input, { target: { value: '31.02.2026' } });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Datum auswählen' }));
    const grid = screen.getByRole('grid');
    // Weeks start on Monday: November 2026 starts on a Sunday, six empty cells first.
    const firstRow = grid.querySelectorAll('tbody tr')[0];
    expect(Array.from(firstRow.children).filter((c) => c.querySelector('button')).length).toBe(1);
    fireEvent.click(within(grid).getByRole('button', { name: /20\. November 2026/ }));
    expect(onChange).toHaveBeenLastCalledWith('2026-11-20');
    expect(screen.queryByRole('grid')).toBeNull();
  });

  it('reads times in the user\'s clock', async () => {
    g.__PLUGIN_REGIONAL__ = { locale: 'en', dateLocale: 'en-US', hour12: true, firstDayOfWeek: 0, timeZone: 'UTC' };
    const onChange = vi.fn();
    render(<kit.TimeField value="14:30" onChange={onChange} ariaLabel="Start" />);
    const input = await screen.findByRole('textbox', { name: 'Start' });
    expect((input as HTMLInputElement).value).toMatch(/2:30\s*PM/i);
    fireEvent.change(input, { target: { value: '9am' } });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenLastCalledWith('09:00');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(onChange).toHaveBeenLastCalledWith('09:15');
  });
});

describe('Markdown', () => {
  it('draws the marks with elements and never HTML', async () => {
    const md = [
      '# Summary',
      'Hello **bold** and *italic* and `code` and snake_case_name.',
      '<script>alert(1)</script><img src=x onerror=alert(1)>',
      '',
      '- one',
      '- two',
      '  1. nested',
      '',
      '```',
      '<b>not bold</b>',
      '```',
    ].join('\n');
    const { container } = render(<kit.Markdown>{md}</kit.Markdown>);
    await waitFor(() => expect(container.querySelector('strong')).not.toBeNull());
    expect(container.querySelector('h3')).toHaveTextContent('Summary');
    expect(container.querySelector('em')).toHaveTextContent('italic');
    expect(container.querySelector('code')).toHaveTextContent('code');
    expect(container.textContent).toContain('snake_case_name');
    expect(container.querySelector('script, img, b')).toBeNull();
    expect(container.textContent).toContain('<script>alert(1)</script>');
    expect(container.querySelectorAll('ul > li')).toHaveLength(2);
    expect(container.querySelector('ul ol li')).toHaveTextContent('nested');
    expect(container.querySelector('pre')).toHaveTextContent('<b>not bold</b>');
  });

  it('opens only web links, through the host', async () => {
    const open = vi.fn();
    bridge.initKitLinkOpener(open);
    const { container } = render(<kit.Markdown text={'See [docs](https://example.org/d), <https://a.example/x>, [bad](javascript:alert(1)) and [file](file:///etc/passwd).'} />);
    await waitFor(() => expect(container.querySelectorAll('a')).toHaveLength(2));
    const links = Array.from(container.querySelectorAll('a'));
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://example.org/d', 'https://a.example/x']);
    fireEvent.click(links[0]);
    expect(open).toHaveBeenCalledWith('https://example.org/d');
    expect(container.textContent).toContain('bad');
    expect(container.textContent).toContain('file');
  });
});

