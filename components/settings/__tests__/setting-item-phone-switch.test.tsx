import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SettingItem, ToggleSwitch, Select } from '../settings-section';

// On a phone a row stacks its control under the text, except a lone switch,
// which stays beside the label as on any phone's settings.

function rowOf(container: HTMLElement): string[] {
  return (container.querySelector('[data-search-label]') as HTMLElement).className.split(/\s+/);
}

describe('SettingItem on a phone', () => {
  it('keeps a switch beside the label at every width', () => {
    const { container } = render(
      <SettingItem label="Plain text only"><ToggleSwitch checked={false} onChange={() => {}} /></SettingItem>,
    );
    const classes = rowOf(container);
    expect(classes).toContain('flex-row');
    expect(classes).not.toContain('flex-col');
  });

  it('puts a select under the text below the sm breakpoint', () => {
    const { container } = render(
      <SettingItem label="Undo send"><Select value="5" onChange={() => {}} options={[{ value: '5', label: '5' }]} /></SettingItem>,
    );
    const classes = rowOf(container);
    expect(classes).toContain('flex-col');
    expect(classes).toContain('sm:flex-row');
  });
});
