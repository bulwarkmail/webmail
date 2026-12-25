import React from 'react';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The plugin UI kit (`@plugin-host/ui`): the app's controls for plugin
// iframes. These tests hold it to the app's components, so a restyle of the
// app shows up as a failing test here instead of plugins drifting off. The
// kit's newer parts follow: touch targets that follow Large targets, the
// empty, loading and error states, and Menu, Skeleton, SectionHeader,
// TagInput, FileButton, ColorSwatchPicker, ChatInput, DateField, TimeField
// and Markdown; and what its fields tell a screen reader.

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, params?: Record<string, unknown>) =>
    params ? `${key}(${Object.values(params).join(',')})` : key,
  useLocale: () => 'en',
}));

const kit = await import('../plugin-sandbox/ui-kit');
const bridge = await import('../plugin-sandbox/ui-kit/floating-dropdown-bridge');
const { KIT_STRINGS, kitString } = await import('../plugin-sandbox/ui-kit/kit-strings');
const { KIT_EXTRA_STRINGS } = await import('../plugin-sandbox/ui-kit/kit-strings-extra');
const { KEYWORD_PALETTE, KEYWORD_PALETTE_ROWS } = await import('@/stores/settings-keywords');
const { Button: AppButton } = await import('@/components/ui/button');
const { Input: AppInput } = await import('@/components/ui/input');

const ROOT = path.resolve(__dirname, '../..');
const source = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');
const classesOf = (el: Element) => el.getAttribute('class')!.split(/\s+/).filter((c) => c !== 'bk').sort();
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

describe('plugin UI kit components', () => {

  it('renders the app\'s own Button and Input', () => {
    render(<>
      <kit.Button variant="secondary" size="sm">Cancel</kit.Button>
      <AppButton variant="outline" size="sm" className="gap-1.5">Cancel app</AppButton>
      <kit.Input placeholder="kit" />
      <AppInput placeholder="app" />
    </>);
    expect(classesOf(screen.getByText('Cancel'))).toEqual(classesOf(screen.getByText('Cancel app')));
    expect(classesOf(screen.getByPlaceholderText('kit'))).toEqual(classesOf(screen.getByPlaceholderText('app')));
  });

  it('maps primary, secondary, ghost and destructive onto the app\'s variants', () => {
    render(<>
      <kit.Button>Primary</kit.Button>
      <kit.Button variant="ghost">Ghost</kit.Button>
      <kit.Button variant="destructive">Delete</kit.Button>
    </>);
    expect(screen.getByText('Primary').className).toContain('bg-primary');
    expect(screen.getByText('Ghost').className).toContain('hover:bg-accent');
    expect(screen.getByText('Delete').className).toContain('bg-destructive');
  });

  it('copies its classes from the app components it stands for', () => {
    // Each kit component that can't reuse an app component copies one; the
    // copy must still be there, word for word.
    const copies: [string, string][] = [
      ['components/settings/settings-section.tsx', 'px-3 py-1.5 text-sm rounded-md bg-muted border border-border text-foreground focus:outline-hidden'],
      ['components/settings/settings-section.tsx', 'inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-150'],
      ['components/settings/settings-section.tsx', 'bg-muted ring-1 ring-inset ring-muted-foreground'],
      ['components/settings/settings-section.tsx', 'inline-block h-4 w-4 transform rounded-full transition-transform duration-150'],
      ['components/settings/settings-section.tsx', 'bg-muted-foreground ltr:translate-x-1 rtl:-translate-x-1'],
      ['components/settings/settings-section.tsx', 'flex gap-2 sm:items-start sm:justify-between sm:gap-4 py-3 border-b border-border last:border-b-0'],
      ['components/settings/settings-section.tsx', 'flex-col sm:flex-row'],
      ['components/settings/settings-section.tsx', 'px-3 py-1.5 text-xs rounded-md transition-colors duration-150'],
      ['components/ui/select-box.tsx', 'w-4 h-4 rounded border flex items-center justify-center shrink-0'],
      ['components/ui/select-box.tsx', 'bg-primary border-primary text-primary-foreground'],
      ['components/ui/select-box.tsx', 'border-muted-foreground/50 bg-background'],
      ['components/calendar/ical-import-modal.tsx', 'flex items-center gap-1.5 px-4 py-2 text-sm font-medium border-b-2 transition-colors'],
      ['components/ui/empty-state.tsx', 'w-12 h-12 mb-4 text-muted-foreground/60'],
      ['components/files/file-views.tsx', 'border-b border-border/60'],
      ['components/files/files-header.tsx', 'px-1.5 py-1 rounded-md transition-colors truncate max-w-[16rem]'],
      ['components/identity/signature-editor.tsx', 'flex w-full rounded-md border bg-background px-3 py-2 text-sm text-foreground transition-all duration-200 hover:border-muted-foreground'],
    ];
    const kitSource = source('lib/plugin-sandbox/ui-kit/components.tsx');
    for (const [file, classes] of copies) {
      expect(source(file), file).toContain(classes);
      for (const word of classes.split(' ')) expect(kitSource, `${word} (from ${file})`).toContain(word);
    }
  });

  // The InfoBar's row and icon and the BarButton are the reader's notice
  // row's (ReaderNotice): the same whole strings on both sides, and the kit
  // draws with them. A word changed on either side fails here.
  it('draws its info bar and bar buttons with the classes of the reader notice', async () => {
    const app = await import('@/components/email/reader-banners');
    const copy = await import('../plugin-sandbox/ui-kit/notice-classes');
    expect(copy.KIT_NOTICE_ROW_CLASS).toBe(app.NOTICE_ROW_CLASS);
    expect(copy.KIT_NOTICE_ICON_CLASS).toBe(app.NOTICE_ICON_CLASS);
    expect(copy.KIT_NOTICE_ACTION_CLASS).toBe(app.NOTICE_ACTION_CLASS);
    const { container, getByRole } = render(
      <>
        <kit.InfoBar icon="mail" title="Line" />
        <kit.BarButton>Load</kit.BarButton>
      </>,
    );
    const icon = container.querySelector('[aria-hidden="true"]') as HTMLElement;
    expect(icon.className).toContain(app.NOTICE_ICON_CLASS);
    expect((icon.parentElement as HTMLElement).className).toBe(app.NOTICE_ROW_CLASS);
    expect(getByRole('button', { name: 'Load' }).className).toContain(app.NOTICE_ACTION_CLASS);
  });

  it('puts bk on each root, which scopes the reset to kit elements', () => {
    const { container } = render(<>
      <kit.Select options={[{ value: 'a', label: 'A' }]} value="a" />
      <kit.Checkbox checked label="Remember" />
      <kit.EmptyState icon="cloud" title="Nothing yet" />
      <kit.ListRow title="report.pdf" icon="report.pdf" meta={['1 MB']} />
      <kit.Badge tone="success">Sent</kit.Badge>
      <kit.DiffView parts={[{ type: 'same', text: 'Hi' }]} />
    </>);
    for (const child of Array.from(container.children)) expect(child.classList.contains('bk'), child.outerHTML.slice(0, 60)).toBe(true);
  });

  it('marks removed and added words in a change preview', () => {
    const { container } = render(<kit.DiffView parts={[{ type: 'same', text: 'Hi ' }, { type: 'del', text: 'Bob' }, { type: 'add', text: 'Robert' }]} />);
    expect(container.querySelector('del')).toHaveTextContent('Bob');
    expect(container.querySelector('del')!.className).toContain('line-through');
    expect(container.querySelector('ins')).toHaveTextContent('Robert');
    expect(container.textContent).toBe('Hi BobRobert');
  });

  it('takes only #rgb and #rrggbb colours for a colour dot', () => {
    const { container } = render(<>
      <kit.ColorDot color="#3b82f6" label="Work" />
      <kit.ColorDot color="red; background-image: url(https://evil.example/x)" />
      <kit.ColorDot color="url(https://evil.example/x)" />
    </>);
    const dots = container.querySelectorAll('span');
    expect((dots[0] as HTMLElement).style.backgroundColor).toBe('rgb(59, 130, 246)');
    expect(dots[0]).toHaveAttribute('aria-label', 'Work');
    expect((dots[1] as HTMLElement).getAttribute('style')).toBeNull();
    expect(dots[1].className).toContain('bg-muted-foreground');
    expect((dots[2] as HTMLElement).getAttribute('style')).toBeNull();
  });

  it('names the select box of a list row and a checkbox without a visible label', () => {
    render(<>
      <kit.ListRow title="report.pdf" checked={false} onCheck={() => {}} />
      <kit.ListRow title="x" checkLabel="Select invoice" checked onCheck={() => {}} />
      <kit.Checkbox checked={false} ariaLabel="Use for all" />
    </>);
    expect(screen.getByRole('checkbox', { name: 'report.pdf' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Select invoice' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Use for all' })).toBeTruthy();
  });

  it('lets fields share a row and shows details as label and value', () => {
    const { container } = render(<>
      <kit.Row fill><kit.Field label="Due"><kit.Input /></kit.Field><kit.Field label="Priority"><kit.Input /></kit.Field></kit.Row>
      <kit.DetailList><kit.DetailRow label="Size">2 MB</kit.DetailRow></kit.DetailList>
    </>);
    expect(container.firstElementChild!.className).toContain('[&>*]:flex-1');
    expect(container.querySelector('dt')).toHaveTextContent('Size');
    expect(container.querySelector('dd')).toHaveTextContent('2 MB');
  });

  it('draws a table with amounts aligned to the end and totals under the last column', () => {
    render(<kit.Table
      label="Items"
      columns={[
        { key: 'name', label: 'Item' },
        { key: 'qty', label: 'Qty', align: 'end', hideNarrow: true },
        { key: 'net', label: 'Net', align: 'end' },
      ]}
      rows={[{ key: 'a', name: 'Consulting', qty: '8 h', net: '800.00' }, { name: 'Travel', qty: '1', net: '120.50' }]}
      summary={[{ label: 'VAT 19 %', value: '174.80' }, { label: 'Total', value: '1,095.30', strong: true }]}
    />);
    const table = screen.getByRole('table', { name: 'Items' });
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Item', 'Qty', 'Net']);
    const travel = screen.getByText('Travel').closest('tr')!;
    expect([...travel.children].map((c) => c.textContent)).toEqual(['Travel', '1', '120.50']);
    expect(screen.getByText('120.50').className).toContain('text-end');
    expect(screen.getByText('1').className).toContain('hidden sm:table-cell');
    const total = screen.getByRole('rowheader', { name: 'Total' });
    expect(total.getAttribute('colspan')).toBe('2');
    expect(total.closest('tr')!.lastElementChild!).toHaveTextContent('1,095.30');
    expect(total.className).toContain('font-semibold');
    expect(table.closest('.bk')).not.toBeNull();
  });

  it('says so when a table has no rows', () => {
    render(<kit.Table columns={[{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }]} rows={[]} empty="No items" />);
    expect(screen.getByText('No items').getAttribute('colspan')).toBe('2');
  });

  it('makes sidebar rows as tall as folder rows on touch screens', () => {
    // The page sets --touch-row-min-h to 44px where folder rows are
    // tap:min-h-[44px] (phones, touch screens below the full desktop); the
    // frame can't see the page's width itself.
    expect(source('components/layout/sidebar/sidebar-row.tsx')).toContain('tap:min-h-[44px]');
    expect(source('app/globals.css')).toMatch(/@media \(width < 37\.5rem\), \(width < 64rem\) and \(pointer: coarse\) \{\s*:root \{\s*--touch-row-min-h: 44px;/);
    render(<kit.SidebarRow label="Anna" onClick={() => {}} />);
    expect(screen.getByRole('button', { name: 'Anna' }).style.minHeight).toBe('var(--touch-row-min-h, 0px)');
  });

  it('draws a checkbox the user can toggle by its label', () => {
    const onChange = vi.fn();
    render(<kit.Checkbox checked={false} onChange={onChange} label="Send as link" hint="For files over 10 MB" />);
    fireEvent.click(screen.getByText('Send as link'));
    expect(onChange).toHaveBeenCalledWith(true);
    expect(screen.getByRole('checkbox', { name: 'Send as link' })).toHaveAttribute('aria-checked', 'false');
  });

  it('is what the sandbox hands a plugin for require("@plugin-host/ui")', async () => {
    const { makePluginRequire, loadRenderer } = await import('../plugin-sandbox/runtime');
    const req = makePluginRequire(null, await loadRenderer());
    expect(req('@plugin-host/ui')).toBe(kit.pluginUiKit);
    expect(Object.keys(kit.pluginUiKit).sort()).toEqual(expect.arrayContaining(['Button', 'Input', 'Select', 'Combobox', 'Checkbox', 'Field', 'Tabs', 'List', 'ListRow', 'Badge', 'EmptyState', 'PageHeader', 'Spinner', 'DialogButtons', 'InfoBar', 'Chip']));
    expect(() => req('left-pad')).toThrow(/not available/);
  });

  it('has stand-ins with the same names in a background frame, which draws nothing', async () => {
    // Loading the kit and React DOM there cost every background frame ~350 kB of parsing.
    const { makePluginRequire } = await import('../plugin-sandbox/runtime');
    const { KIT_NAMES } = await import('../plugin-sandbox/ui-kit/names');
    const req = makePluginRequire(null);
    const ui = req('@plugin-host/ui') as Record<string, unknown>;

    expect([...KIT_NAMES].sort()).toEqual(Object.keys(kit.pluginUiKit).sort());
    expect(Object.keys(ui).sort()).toEqual(Object.keys(kit.pluginUiKit).sort());
    expect(ui.KIT_VERSION).toBe(kit.KIT_VERSION);
    expect(() => (ui.Button as () => void)()).toThrow(/only works in a slot frame/);
    const { createPortal } = req('react-dom') as { createPortal: () => void };
    expect(() => createPortal()).toThrow(/only works in a slot frame/);
    expect((req('react-dom') as { then?: unknown }).then).toBeUndefined();
  });
});

describe('DialogButtons', () => {
  it('hands its buttons to the host and runs onClick when the host reports a click', () => {
    const setDialogButtons = vi.fn();
    const onClick = vi.fn();
    const ui = (n: number) => (
      <kit.SlotPropsContext.Provider value={{ setDialogButtons, dialogButtonClick: { id: 'send', n } }}>
        <kit.DialogButtons buttons={[{ id: 'cancel', label: 'Cancel', variant: 'secondary' }, { id: 'send', label: 'Send', busy: true }]} onClick={onClick} />
      </kit.SlotPropsContext.Provider>
    );
    const { container, rerender } = render(ui(0));
    expect(container.innerHTML).toBe('');
    expect(setDialogButtons).toHaveBeenLastCalledWith([{ id: 'cancel', label: 'Cancel', variant: 'secondary' }, { id: 'send', label: 'Send', busy: true }]);
    expect(onClick).not.toHaveBeenCalled();
    rerender(ui(1));
    expect(onClick).toHaveBeenCalledWith('send');
    rerender(ui(1));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('draws the buttons itself outside a host dialog', () => {
    const onClick = vi.fn();
    render(<kit.DialogButtons buttons={[{ id: 'ok', label: 'Save' }]} onClick={onClick} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onClick).toHaveBeenCalledWith('ok');
  });
});

describe('plugin dialog footer', () => {
  it('draws the plugin\'s buttons in the app\'s footer and passes clicks back', async () => {
    let slotProps: Record<string, unknown> = {};
    vi.doMock('@/components/plugins/plugin-iframe-slot', () => ({
      PluginIframeSlot: ({ extraProps }: { extraProps: Record<string, unknown> }) => { slotProps = extraProps; return null; },
    }));
    const dialogs = await import('../plugin-sandbox/host-dialog');
    const { PluginDialogHost } = await import('@/components/plugins/plugin-dialog-host');
    render(<PluginDialogHost />);
    let result: unknown;
    act(() => { void dialogs.awaitCustomDialog({ pluginId: 'paperless', title: 'Send to Paperless', slot: 'plugin-dialog' } as never).then((r: unknown) => { result = r; }); });
    expect(screen.getByRole('dialog', { name: 'Send to Paperless' })).toBeTruthy();
    expect(screen.getByText('from_plugin(paperless)')).toBeTruthy();

    act(() => (slotProps.setDialogButtons as (b: unknown) => void)([
      { id: 'cancel', label: 'Cancel', variant: 'secondary' },
      { id: 'send', label: 'Send', disabled: true, icon: 'send' },
      { id: 'bad id!', label: 'Dropped' },
      { id: 'x', label: '' },
    ]));
    const footer = document.querySelector('[data-plugin-dialog-buttons]')!;
    const buttons = Array.from(footer.querySelectorAll('button'));
    expect(buttons.map((b) => b.textContent)).toEqual(['Cancel', 'Send']);
    expect(buttons[0].className).toContain('border-input');
    expect(buttons[1]).toBeDisabled();
    // Named icons load lazily (components/icons/use-named-icon), so the glyph
    // arrives a tick after the button.
    await waitFor(() => expect(buttons[1].querySelector('svg')).not.toBeNull());
    expect(buttons[0].querySelector('svg')).toBeNull();

    fireEvent.click(buttons[0]);
    expect(slotProps.dialogButtonClick).toEqual({ id: 'cancel', n: 1 });
    fireEvent.click(buttons[0]);
    expect(slotProps.dialogButtonClick).toEqual({ id: 'cancel', n: 2 });

    act(() => (slotProps.onResult as (v: unknown) => void)(null));
    await act(async () => {});
    expect(result).toBeNull();
    vi.doUnmock('@/components/plugins/plugin-iframe-slot');
    // The dialog host is the first import here that loads the app's stores
    // (the kit no longer does), and transforming them takes a while.
  }, 30_000);
});

describe('Combobox', () => {
  const options = [
    { value: 'apple', label: 'Apple' },
    { value: 'banana', label: 'Banana' },
    { value: 'cherry', label: 'Cherry' },
  ];

  it('opens and filters options on input', () => {
    render(<kit.Combobox options={options} />);
    const input = screen.getByRole('combobox');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'ban' } });
    expect(input).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('listbox')).toBeTruthy();
    expect(screen.getByText('Banana')).toBeTruthy();
    expect(screen.queryByText('Apple')).toBeNull();
  });

  it('selects option on click', () => {
    const onChange = vi.fn();
    render(<kit.Combobox options={options} onChange={onChange} />);
    const input = screen.getByRole('combobox');
    fireEvent.click(input);
    fireEvent.click(screen.getByText('Cherry'));
    expect(onChange).toHaveBeenCalledWith('cherry');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('navigates with keyboard and selects on Enter', () => {
    const onChange = vi.fn();
    render(<kit.Combobox options={options} onChange={onChange} />);
    const input = screen.getByRole('combobox');
    fireEvent.keyDown(input, { key: 'ArrowDown' }); // opens dropdown
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.keyDown(input, { key: 'ArrowDown' }); // highlight next
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('banana');
  });

  it('highlights the first match of typed text, so Enter picks it', () => {
    const onChange = vi.fn();
    const many = [...options, { value: 'date', label: 'Date' }, { value: 'sour', label: 'Sour cherry' }];
    render(<kit.Combobox options={many} value="date" onChange={onChange} />);
    const input = screen.getByRole('combobox');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'cher' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('cherry');
  });

  it('clears selection when clear button is clicked without opening dropdown', () => {
    const onChange = vi.fn();
    render(<kit.Combobox options={options} value="banana" onChange={onChange} />);
    const clearBtn = screen.getByLabelText('Clear');
    fireEvent.click(clearBtn);
    expect(onChange).toHaveBeenCalledWith('');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('closes dropdown and clears selection if clear button is clicked while open', () => {
    const onChange = vi.fn();
    render(<kit.Combobox options={options} value="banana" onChange={onChange} />);
    const input = screen.getByRole('combobox');
    fireEvent.focus(input);
    expect(screen.getByRole('listbox')).toBeTruthy();

    const clearBtn = screen.getByLabelText('Clear');
    fireEvent.click(clearBtn);
    expect(onChange).toHaveBeenCalledWith('');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('supports multiselect mode with chip rendering, toggling and backspace removal', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <kit.Combobox options={options} multiple value={['apple']} onChange={onChange} />
    );
    expect(screen.getByRole('checkbox', { name: 'Apple' })).toBeTruthy();
    expect(screen.getByLabelText('Remove Apple')).toBeTruthy();

    // Clicking remove chip does not open dropdown
    fireEvent.click(screen.getByLabelText('Remove Apple'));
    expect(onChange).toHaveBeenCalledWith([]);
    expect(screen.queryByRole('listbox')).toBeNull();

    // Open dropdown and toggle cherry
    const input = screen.getByRole('combobox');
    fireEvent.focus(input);
    fireEvent.click(screen.getByText('Cherry'));
    expect(onChange).toHaveBeenCalledWith(['apple', 'cherry']);

    // Backspace on empty input removes last value
    rerender(<kit.Combobox options={options} multiple value={['apple', 'cherry']} onChange={onChange} />);
    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(onChange).toHaveBeenCalledWith(['apple']);
  });

  it('associates label when wrapped in Field', () => {
    render(<kit.Field label="Fruit"><kit.Combobox options={options} /></kit.Field>);
    expect(screen.getByLabelText('Fruit')).toBeInstanceOf(HTMLInputElement);
  });
});

describe('Combobox floating dropdown bridge', () => {
  const options = [
    { value: 'apple', label: 'Apple' },
    { value: 'banana', label: 'Banana' },
  ];

  it('delegates dropdown rendering to the host when supported and handles host selection', async () => {
    const bridge = await import('../plugin-sandbox/ui-kit/floating-dropdown-bridge');
    const sentMessages: any[] = [];
    bridge.initFloatingDropdownBridge(
      (msg) => { sentMessages.push(msg); },
      () => true,
    );

    const onChange = vi.fn();
    render(<kit.Combobox options={options} onChange={onChange} id="fruit-picker" />);
    const input = screen.getByRole('combobox');
    fireEvent.focus(input);

    // Dropdown listbox is NOT rendered inside the component root
    expect(screen.queryByRole('listbox')).toBeNull();

    // Verify open message was sent to host
    expect(sentMessages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'floating-dropdown-open',
          id: 'fruit-picker-listbox',
          options,
        }),
      ]),
    );

    // Host selects banana
    act(() => {
      bridge.dispatchFloatingDropdownEvent('fruit-picker-listbox', {
        type: 'select',
        option: options[1],
      });
    });

    expect(onChange).toHaveBeenCalledWith('banana');

    // Tear down bridge for following tests
    bridge.initFloatingDropdownBridge(null as any, () => false);
  });

  it('supports multiselect toggling and updates host with selected values', async () => {
    const bridge = await import('../plugin-sandbox/ui-kit/floating-dropdown-bridge');
    const sentMessages: any[] = [];
    bridge.initFloatingDropdownBridge(
      (msg) => { sentMessages.push(msg); },
      () => true,
    );

    const onChange = vi.fn();
    render(<kit.Combobox options={options} multiple value={['apple']} onChange={onChange} id="tag-picker" />);
    const input = screen.getByRole('combobox');
    fireEvent.focus(input);

    expect(screen.queryByRole('listbox')).toBeNull();

    // Host selects banana
    act(() => {
      bridge.dispatchFloatingDropdownEvent('tag-picker-listbox', {
        type: 'select',
        option: options[1],
      });
    });

    expect(onChange).toHaveBeenCalledWith(['apple', 'banana']);

    // Tear down bridge
    bridge.initFloatingDropdownBridge(null as any, () => false);
  });
});

describe('plugin-kit.css', () => {
  it('builds the kit\'s utilities without the global Tailwind reset', async () => {
    const out = await builtKitCss();
    expect(out).toContain('.bg-primary');
    expect(out).toContain('.h-10');
    expect(out).toContain('--color-primary: var(--color-primary)');
    // Preflight would restyle every plugin written before the kit.
    expect(out).not.toMatch(/(^|[\s,}])\*,\s*::after,\s*::before/);
    expect(out).not.toMatch(/(^|\n)\s*html,\s*:host\s*\{/);
    // Only the kit's sources are scanned: an app-only class stays out.
    expect(out).not.toContain('.email-content-wrapper');
    expect(out.length).toBeLessThan(80_000);
    // Kit components whose root is the button itself (SidebarRow, RowAction)
    // get the reset too, not only buttons inside a kit element.
    const reset = out.split('}').find((rule) => /font:\s*inherit/.test(rule)) ?? '';
    expect(reset).toMatch(/button\.bk/);
    expect(reset).toMatch(/\.bk button/);
  }, 60_000);

  it('draws the focus outline on kit controls, since the kit has no focus rings', () => {
    const css = readFileSync(path.join(ROOT, 'app/(sandbox)/plugin-kit.css'), 'utf8');
    const rule = css.split('}').find((r) => r.includes(':focus-visible') && /outline:\s*2px solid var\(--color-ring\)/.test(r));
    expect(rule).toBeDefined();
    expect(rule).toMatch(/\.bk \*/);
    expect(source('lib/plugin-sandbox/ui-kit/components.tsx')).not.toMatch(/focus(-visible)?:ring/);
    expect(source('components/ui/button.tsx')).not.toMatch(/focus(-visible)?:ring/);
  });
});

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

describe('empty, loading and error states', () => {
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

describe('Skeleton and SectionHeader', () => {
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

describe('ListRow keys', () => {
  it('leaves the keys of the controls in a row to them', () => {
    const onClick = vi.fn();
    render(<kit.List><kit.ListRow title="a.pdf" checked={false} onCheck={() => {}} onClick={onClick} actions={<kit.RowAction icon="trash" label="Delete a" />} /></kit.List>);
    // Not prevented: the browser then clicks the button or ticks the box.
    expect(fireEvent.keyDown(screen.getByRole('button', { name: 'Delete a' }), { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(screen.getByRole('checkbox'), { key: ' ' })).toBe(true);
    expect(onClick).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('listitem'), { key: 'Enter' });
    expect(onClick).toHaveBeenCalledTimes(1);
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

  it('opens the month it is in the time zone of the app', async () => {
    g.__PLUGIN_REGIONAL__ = { locale: 'en', dateLocale: 'en-US', hour12: true, firstDayOfWeek: 0, timeZone: 'Australia/Sydney' };
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-31T21:00:00Z') });
    try {
      render(<kit.DateField value="" onChange={() => {}} ariaLabel="Due" />);
      await screen.findByRole('textbox', { name: 'Due' });
      fireEvent.click(screen.getByRole('button', { name: 'Pick a date' }));
      expect(screen.getByRole('grid', { name: 'November 2026' })).toBeInTheDocument();
      expect(screen.getByRole('button', { current: 'date' })).toHaveTextContent('1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the focus on a day with Page Up and Page Down', async () => {
    g.__PLUGIN_REGIONAL__ = { locale: 'en', dateLocale: 'en-US', hour12: true, firstDayOfWeek: 0, timeZone: 'UTC' };
    render(<kit.DateField value="2026-10-31" onChange={() => {}} ariaLabel="Due" max="2027-01-15" />);
    await screen.findByRole('textbox', { name: 'Due' });
    fireEvent.click(screen.getByRole('button', { name: 'Pick a date' }));
    const press = (key: string) => {
      fireEvent.keyDown(document.activeElement!, { key });
      return document.activeElement!.getAttribute('data-day');
    };
    expect(press('PageDown')).toBe('2026-11-30');
    expect(press('PageDown')).toBe('2026-12-30');
    expect(press('PageDown')).toBe('2027-01-15');
    expect(press('PageDown')).toBe('2027-01-15');
    expect(press('PageUp')).toBe('2026-12-15');
    expect(press('ArrowRight')).toBe('2026-12-16');
  });

  it('gives an empty value once the text of a filled field is cleared', async () => {
    g.__PLUGIN_REGIONAL__ = { locale: 'en', dateLocale: 'en-US', hour12: true, firstDayOfWeek: 0, timeZone: 'UTC' };
    const onChange = vi.fn();
    render(<kit.DateField value="2026-11-05" onChange={onChange} ariaLabel="Due" />);
    const input = await screen.findByRole('textbox', { name: 'Due' });
    fireEvent.change(input, { target: { value: '' } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(onChange.mock.calls).toEqual([['']]);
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

describe('plugin UI kit accessibility', () => {
  it('reads a Field\'s hint with its control', () => {
    render(<kit.Field label="Title" hint="Shown in Paperless"><kit.Input /></kit.Field>);
    const input = screen.getByLabelText('Title');
    expect(input).toHaveAccessibleDescription('Shown in Paperless');
    expect(input).not.toHaveAttribute('aria-invalid');
  });

  it('marks a Field with an error invalid and reads the error', () => {
    render(<kit.Field label="Title" error="Title is missing" required><kit.Input /></kit.Field>);
    const input = screen.getByRole('textbox', { name: 'Title' });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAttribute('aria-required', 'true');
    expect(input).toHaveAccessibleDescription('Title is missing');
  });

  it('names the clear button of a search box in the app language', () => {
    g.__PLUGIN_LOCALE__ = 'de';
    render(<kit.SearchInput value="x" onChange={() => {}} label="Search" />);
    expect(screen.getByRole('button', { name: 'Suche leeren' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '×' })).toBeNull();
  });

  it('falls back from a regional locale to its language, then English', () => {
    g.__PLUGIN_LOCALE__ = 'de-AT';
    expect(kitString('clear')).toBe('Leeren');
    g.__PLUGIN_LOCALE__ = 'xx';
    expect(kitString('remove_named', { name: 'Apple' })).toBe('Remove Apple');
  });

  it('has every kit string in every app locale', () => {
    const dir = path.resolve(__dirname, '../../locales');
    const locales = readdirSync(dir).filter((d) => statSync(path.join(dir, d)).isDirectory() && !d.startsWith('_'));
    const keys = Object.keys(KIT_STRINGS.en).sort();
    const extraKeys = Object.keys(KIT_EXTRA_STRINGS.en).sort();
    for (const locale of locales) {
      expect(Object.keys(KIT_STRINGS[locale] ?? {}).sort(), locale).toEqual(keys);
      // The strings the date fields and colour picker load with them.
      expect(Object.keys(KIT_EXTRA_STRINGS[locale] ?? {}).sort(), `${locale} (extra)`).toEqual(extraKeys);
    }
  });
});
