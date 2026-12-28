import { createRef } from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RecipientChipInput } from '../recipient-chip-input';

describe('recipient chip label', () => {
  it('shows the address when the name reads as another one', () => {
    render(
      <RecipientChipInput
        labelId="to"
        chips={[
          { name: 'ceo@company.example', email: 'x@elsewhere.example' },
          { name: 'Ann Example', email: 'ann@company.example' },
        ]}
        onChipsChange={vi.fn()}
        inputText=""
        onInputChange={vi.fn()}
        inputRef={createRef<HTMLInputElement>()}
        placeholder=""
        field="to"
        autocomplete={{ dropdownRefs: { to: createRef() }, results: [], activeIndex: -1 } as never}
        onMoveChip={vi.fn()}
      />,
    );
    expect(screen.getByText('x@elsewhere.example', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText('ceo@company.example', { exact: true })).toBeNull();
    expect(screen.getByText('Ann Example', { exact: true })).toBeInTheDocument();
  });
});
