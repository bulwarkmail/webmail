import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { MvSearchForm } from '../mv-search-form';

describe('MvSearchForm', () => {
  it('edits the filters without searching, and searches on submit', () => {
    const onChange = vi.fn();
    const onSearch = vi.fn();
    render(<MvSearchForm filters={DEFAULT_SEARCH_FILTERS} onChange={onChange} query="" onQueryChange={vi.fn()} onSearch={onSearch} onClear={() => {}} />);

    fireEvent.change(screen.getByLabelText('from'), { target: { value: 'alice' } });
    expect(onChange).toHaveBeenCalledWith({ from: 'alice' });
    fireEvent.click(screen.getByLabelText('has_attachment_check'));
    expect(onChange).toHaveBeenCalledWith({ hasAttachment: true });
    expect(onSearch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'search' }));
    expect(onSearch).toHaveBeenCalledTimes(1);
  });

  it('shows the search text as Has the words and edits it without searching', () => {
    const onChange = vi.fn();
    const onQueryChange = vi.fn();
    const onSearch = vi.fn();
    render(<MvSearchForm filters={DEFAULT_SEARCH_FILTERS} onChange={onChange} query="invoice" onQueryChange={onQueryChange} onSearch={onSearch} onClear={() => {}} />);
    const field = screen.getByLabelText('has_words') as HTMLInputElement;
    expect(field.value).toBe('invoice');
    fireEvent.change(field, { target: { value: '' } });
    expect(onQueryChange).toHaveBeenLastCalledWith('');
    expect(onChange).not.toHaveBeenCalled();
    expect(onSearch).not.toHaveBeenCalled();
  });

  it('labels the body field Message body and keeps it a body filter', () => {
    const onChange = vi.fn();
    const onQueryChange = vi.fn();
    render(<MvSearchForm filters={DEFAULT_SEARCH_FILTERS} onChange={onChange} query="" onQueryChange={onQueryChange} onSearch={() => {}} onClear={() => {}} />);
    fireEvent.change(screen.getByLabelText('message_body'), { target: { value: 'invoice' } });
    expect(onChange).toHaveBeenCalledWith({ body: 'invoice' });
    expect(onQueryChange).not.toHaveBeenCalled();
  });

  it('clears on Clear', () => {
    const onClear = vi.fn();
    render(<MvSearchForm filters={DEFAULT_SEARCH_FILTERS} onChange={vi.fn()} query="invoice" onQueryChange={vi.fn()} onSearch={() => {}} onClear={onClear} />);
    fireEvent.click(screen.getByRole('button', { name: 'clear' }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it('unticking a criterion drops it rather than searching for its opposite', () => {
    const onChange = vi.fn();
    render(
      <MvSearchForm filters={{ ...DEFAULT_SEARCH_FILTERS, isUnread: true }} onChange={onChange} query="" onQueryChange={vi.fn()} onSearch={() => {}} onClear={() => {}} />,
    );
    fireEvent.click(screen.getByLabelText('unread'));
    expect(onChange).toHaveBeenCalledWith({ isUnread: null });
  });

  it('ticks No tags on and off', () => {
    const onChange = vi.fn();
    const { rerender } = render(<MvSearchForm filters={DEFAULT_SEARCH_FILTERS} onChange={onChange} query="" onQueryChange={vi.fn()} onSearch={() => {}} onClear={() => {}} />);
    fireEvent.click(screen.getByLabelText('no_tags'));
    expect(onChange).toHaveBeenLastCalledWith({ untagged: true });
    rerender(<MvSearchForm filters={{ ...DEFAULT_SEARCH_FILTERS, untagged: true }} onChange={onChange} query="" onQueryChange={vi.fn()} onSearch={() => {}} onClear={() => {}} />);
    expect((screen.getByLabelText('no_tags') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByLabelText('no_tags'));
    expect(onChange).toHaveBeenLastCalledWith({ untagged: false });
  });

  it('offers older than presets, custom duration, and clears fixed dates when picked', () => {
    const onChange = vi.fn();
    render(
      <MvSearchForm
        filters={{ ...DEFAULT_SEARCH_FILTERS, dateAfter: '2026-01-01' }}
        onChange={onChange}
        query=""
        onQueryChange={vi.fn()}
        onSearch={() => {}}
        onClear={() => {}}
      />,
    );
    fireEvent.change(screen.getByLabelText('date_within'), { target: { value: 'older_6m' } });
    expect(onChange).toHaveBeenLastCalledWith({ dateAfter: '', dateBefore: '', olderThan: { value: 6, unit: 'months' } });

    fireEvent.change(screen.getByLabelText('date_within'), { target: { value: 'older_custom' } });
    fireEvent.change(screen.getByLabelText('older_than_amount'), { target: { value: '14' } });
    expect(onChange).toHaveBeenLastCalledWith({ dateAfter: '', dateBefore: '', olderThan: { value: 14, unit: 'months' } });
    fireEvent.change(screen.getByLabelText('older_than_unit'), { target: { value: 'days' } });
    expect(onChange).toHaveBeenLastCalledWith({ dateAfter: '', dateBefore: '', olderThan: { value: 14, unit: 'days' } });
  });
});
