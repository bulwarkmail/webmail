import React from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/locales/en/common.json';

// Settings > Appearance > Layout: Interface layout and Mail layout each draw
// a small screen of the option under the pointer or focus, the selected one
// otherwise, and each drawing carries the other setting's current choice.

vi.mock('next-intl', () => ({
  useTranslations: (ns?: string) => (key: string) => (ns ? `${ns}.${key}` : key),
}));

const screen = vi.hoisted(() => ({ wide: true, touch: false }));
vi.mock('@/hooks/use-media-query', async (importOriginal) => ({ ...(await importOriginal<object>()), useIsDesktop: () => screen.wide, useMediaQuery: () => screen.touch }));

const { LayoutSection } = await import('../layout-settings');
const { usePolicyStore } = await import('@/stores/policy-store');
const { useSettingsStore } = await import('@/stores/settings-store');
const { DEFAULT_POLICY } = await import('@/lib/admin/types');

const MV_LABEL = 'settings.appearance.interface_layout.mountain_view';
const DEFAULT_LABEL = 'settings.appearance.interface_layout.default';

beforeEach(() => {
  usePolicyStore.setState({ policy: { ...DEFAULT_POLICY } });
  useSettingsStore.setState({ interfaceLayout: 'default', mailLayout: 'split' });
});

function setup() {
  const view = render(<LayoutSection />);
  const preview = (id: string) => view.getByTestId(id);
  const drawing = (id: string) => preview(id).querySelector('[data-shell]') as HTMLElement;
  return { ...view, preview, drawing };
}

describe('interface layout preview', () => {
  it('draws a preview for each option', () => {
    const { getByRole, preview, drawing } = setup();
    const card = () => preview('interface-layout-preview');

    fireEvent.pointerOver(getByRole('button', { name: MV_LABEL }));
    expect(card().dataset.option).toBe('mountain-view');
    expect(card()).toHaveTextContent('layout_preview.mountain_view_description');
    expect(drawing('interface-layout-preview').dataset.shell).toBe('mountain-view');
    // Mountain View always opens a conversation in place of the list.
    expect(drawing('interface-layout-preview').dataset.mail).toBe('focus');

    fireEvent.pointerOver(getByRole('button', { name: DEFAULT_LABEL }));
    expect(card().dataset.option).toBe('default');
    expect(card()).toHaveTextContent('layout_preview.default_description');
    const shell = drawing('interface-layout-preview');
    expect(shell.dataset.shell).toBe('default');
    expect(shell.querySelector('[data-part="apps"]')).not.toBeNull();
    expect(shell.querySelector('[data-part="folders"]')).not.toBeNull();
    expect(shell.querySelector('[data-part="search"]')).not.toBeNull();
  });

  it('shows the hovered option and goes back to the selected one on leave', () => {
    const { getByRole, preview } = setup();
    const card = () => preview('interface-layout-preview');
    expect(card().dataset.option).toBe('default');

    const mv = getByRole('button', { name: MV_LABEL });
    fireEvent.pointerOver(mv);
    expect(card().dataset.option).toBe('mountain-view');
    // Comparing doesn't talk: screen readers keep the selected option.
    expect(preview('interface-layout-preview-status')).toHaveTextContent(DEFAULT_LABEL);

    fireEvent.pointerLeave(mv.closest('[role="group"]')!.parentElement!);
    expect(card().dataset.option).toBe('default');
  });

  it('shows the focused option and goes back to the selected one on blur', () => {
    const { getByRole, preview } = setup();
    const card = () => preview('interface-layout-preview');
    const mv = getByRole('button', { name: MV_LABEL });

    act(() => mv.focus());
    expect(card().dataset.option).toBe('mountain-view');
    act(() => mv.blur());
    expect(card().dataset.option).toBe('default');
  });

  it('says the new title once an option is chosen', () => {
    const { getByRole, preview } = setup();
    fireEvent.click(getByRole('button', { name: MV_LABEL }));
    expect(useSettingsStore.getState().interfaceLayout).toBe('mountain-view');
    expect(preview('interface-layout-preview-status')).toHaveTextContent(MV_LABEL);
  });

  it('draws the default layout with the saved mail layout', () => {
    useSettingsStore.setState({ mailLayout: 'horizontal' });
    const { drawing } = setup();
    expect(drawing('interface-layout-preview').dataset.mail).toBe('horizontal');
  });
});

describe('mail layout preview', () => {
  it('follows the hovered mail layout and restores the selected one', () => {
    const { getByRole, preview } = setup();
    const card = () => preview('mail-layout-preview');
    expect(card().dataset.option).toBe('split');

    const focus = getByRole('button', { name: 'settings.email_behavior.mail_layout.focus' });
    fireEvent.pointerOver(focus);
    expect(card().dataset.option).toBe('focus');
    expect(card()).toHaveTextContent('settings.email_behavior.mail_layout.focus_description');
    expect(preview('mail-layout-preview-status')).toHaveTextContent('settings.email_behavior.mail_layout.split');

    fireEvent.pointerLeave(focus.closest('[role="group"]')!.parentElement!);
    expect(card().dataset.option).toBe('split');
  });

  it('draws the message below the folders and the list in the full-width layout', () => {
    useSettingsStore.setState({ mailLayout: 'wide' });
    const { drawing } = setup();
    const reader = drawing('mail-layout-preview').querySelector('[data-part="reader"]');
    expect(reader).not.toBeNull();
    expect(reader!.parentElement!.querySelector('[data-part="folders"]')).not.toBeNull();
  });

  // The full-width layout had none, and its key showed instead.
  it.each(['split', 'focus', 'horizontal', 'wide'] as const)('has a name and a description for the %s layout', (layout) => {
    const texts = en.settings.email_behavior.mail_layout;
    expect(texts[layout]).toBeTruthy();
    expect(texts[`${layout}_description`]).toBeTruthy();
  });

  it('draws the shell of the interface layout in use', () => {
    const { drawing } = setup();
    const shell = drawing('mail-layout-preview');
    expect(shell.dataset.shell).toBe('default');
    // The default layout's app rail and folder sidebar, around the list.
    expect(shell.querySelector('[data-part="apps"]')).not.toBeNull();
    expect(shell.querySelector('[data-part="folders"]')).not.toBeNull();
    expect(shell.dataset.mail).toBe('split');
  });
});

describe('tabs as the third layout', () => {
  const TABS_LABEL = 'settings.appearance.interface_layout.tabs';
  const choices = (view: ReturnType<typeof setup>) => [...view.preview('interface-layout-preview').parentElement!.querySelectorAll('[data-option-value]')].map((el) => (el as HTMLElement).dataset.optionValue);
  const lock = (settings: Record<string, unknown>) => usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, restrictions: Object.fromEntries(Object.keys(settings).map((key) => [key, { locked: true }])) } as never });

  beforeEach(() => {
    Object.assign(screen, { wide: true, touch: false });
    window.matchMedia = vi.fn((query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as never;
    useSettingsStore.setState({ proInterface: false });
  });

  it('says in a narrow window why tabs cannot be picked, and leaves them out on a phone', () => {
    screen.wide = false;
    const narrow = setup();
    fireEvent.click(narrow.getByRole('button', { name: TABS_LABEL }));
    expect(useSettingsStore.getState().proInterface).toBe(false);
    expect(narrow.getByRole('button', { name: TABS_LABEL })).toHaveAttribute('aria-disabled', 'true');
    expect(narrow.getByRole('button', { name: TABS_LABEL })).toHaveAttribute('title', 'settings.appearance.interface_layout.tabs_narrow');
    narrow.unmount();
    screen.touch = true;
    expect(choices(setup())).toEqual(['default', 'mountain-view']);
  });

  it('turns tabs on for this device and leaves the layout every device shares alone', () => {
    useSettingsStore.setState({ interfaceLayout: 'mountain-view' });
    const view = setup();
    fireEvent.pointerOver(view.getByRole('button', { name: TABS_LABEL }));
    expect(view.drawing('interface-layout-preview').querySelector('[data-part="tabs"]')).not.toBeNull();
    fireEvent.click(view.getByRole('button', { name: TABS_LABEL }));
    expect(useSettingsStore.getState()).toMatchObject({ proInterface: true, interfaceLayout: 'default', ownLayout: { interfaceLayout: 'mountain-view' } });
    expect(view.preview('interface-layout-preview-status')).toHaveTextContent(TABS_LABEL);

    fireEvent.click(view.getByRole('button', { name: DEFAULT_LABEL }));
    expect(useSettingsStore.getState()).toMatchObject({ proInterface: false, interfaceLayout: 'default', ownLayout: {} });
  });

  it('is chosen for somebody who had tabs on already', () => {
    useSettingsStore.setState({ proInterface: true });
    expect(setup().preview('interface-layout-preview-status')).toHaveTextContent(TABS_LABEL);
  });

  it('is not offered where the operator turned it off, and the only one where they turned it on', () => {
    lock({ proInterface: false });
    const off = setup();
    expect(choices(off)).toEqual(['default', 'mountain-view']);
    off.unmount();
    useSettingsStore.setState({ proInterface: true });
    expect(choices(setup())).toEqual(['tabs']);
  });
});
