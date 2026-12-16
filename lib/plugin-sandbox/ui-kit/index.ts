// `@plugin-host/ui`: the module plugins require for the app's controls.
// See components.tsx. Adding an export is a plugin API change: list it in
// KIT_EXPORTS below (the plugins repo's docs and fake API read that list)
// and in names.ts.

import * as components from './components';
import * as parts from './parts';
import { DialogButtons, useSlotProps } from './dialog-buttons';
import { Menu } from './menu';
import { ColorSwatchPicker, DateField, Markdown, TimeField } from './lazy';
import { KIT_VERSION } from './names';

export * from './components';
export * from './parts';
export { Menu } from './menu';
export type { KitMenuItem, KitMenuProps } from './menu';
export { ColorSwatchPicker, DateField, Markdown, TimeField } from './lazy';
export type { KitColorSwatchPickerProps } from './lazy';
export type { KitDateFieldProps, KitTimeFieldProps } from './date-fields';
export type { KitMarkdownProps } from './markdown';
export { DialogButtons, SlotPropsContext, useSlotProps } from './dialog-buttons';
export type { DialogButtonSpec } from './dialog-buttons';

export { KIT_VERSION };

export const pluginUiKit = Object.freeze({
  ...components,
  ...parts,
  Menu,
  ColorSwatchPicker,
  DateField,
  TimeField,
  Markdown,
  DialogButtons,
  useSlotProps,
  KIT_VERSION,
});

export const KIT_EXPORTS = Object.freeze(Object.keys(pluginUiKit).sort());
