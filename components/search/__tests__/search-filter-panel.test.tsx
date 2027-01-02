import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { DEFAULT_SEARCH_FILTERS, type SearchFilters } from '@/lib/jmap/search-utils';
import { SearchFilterPanel, daysAgo } from '../search-filter-panel';

function renderPanel(filters: Partial<SearchFilters> = {}, query = '') {
  const onChange = vi.fn();
  const onQueryChange = vi.fn();
  const onClearAll = vi.fn();
  const onDone = vi.fn();
  render(
    <SearchFilterPanel
      filters={{ ...DEFAULT_SEARCH_FILTERS, ...filters }}
      onChange={onChange}
      query={query}
      onQueryChange={onQueryChange}
      onClearAll={onClearAll}
      onDone={onDone}
    />,
  );
  return { onChange, onQueryChange, onClearAll, onDone };
}

describe('SearchFilterPanel', () => {
  it('turns Unread and Read on and off, without a hidden third state', () => {
    const { onChange } = renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'unread' }));
    expect(onChange).toHaveBeenLastCalledWith({ isUnread: true }, 'now');
    fireEvent.click(screen.getByRole('button', { name: 'read' }));
    expect(onChange).toHaveBeenLastCalledWith({ isUnread: false }, 'now');
  });

  it('marks an active chip as pressed and turns it off on the next click', () => {
    const { onChange } = renderPanel({ isStarred: true });
    const starred = screen.getByRole('button', { name: 'starred' });
    expect(starred.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(starred);
    expect(onChange).toHaveBeenLastCalledWith({ isStarred: null }, 'now');
  });

  it('turns No tags on and off', () => {
    const { onChange } = renderPanel();
    const chip = screen.getByRole('button', { name: 'no_tags' });
    expect(chip.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(chip);
    expect(onChange).toHaveBeenLastCalledWith({ untagged: true }, 'now');
  });

  it('shows an active No tags chip as pressed and turns it off', () => {
    const { onChange } = renderPanel({ untagged: true });
    const chip = screen.getByRole('button', { name: 'no_tags' });
    expect(chip.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(chip);
    expect(onChange).toHaveBeenLastCalledWith({ untagged: false }, 'now');
  });

  it('shows every field at once, and debounces the text ones', () => {
    const { onChange } = renderPanel();
    fireEvent.change(screen.getByLabelText('from'), { target: { value: 'alice' } });
    expect(onChange).toHaveBeenLastCalledWith({ from: 'alice' }, 'debounced');
    expect(screen.getByLabelText('has_words')).toBeTruthy();
    expect(screen.getByLabelText('date_within')).toBeTruthy();
  });

  it('labels the body field Message body and keeps it a body filter', () => {
    const { onChange, onQueryChange } = renderPanel();
    fireEvent.change(screen.getByLabelText('message_body'), { target: { value: 'invoice' } });
    expect(onChange).toHaveBeenLastCalledWith({ body: 'invoice' }, 'debounced');
    expect(onQueryChange).not.toHaveBeenCalled();
  });

  it('shows the search text as Has the words, and edits it after the pause', () => {
    const { onChange, onQueryChange } = renderPanel({}, 'invoice');
    const field = screen.getByLabelText('has_words') as HTMLInputElement;
    expect(field.value).toBe('invoice');
    fireEvent.change(field, { target: { value: 'invoice march' } });
    expect(onQueryChange).toHaveBeenLastCalledWith('invoice march', 'debounced');
    fireEvent.change(field, { target: { value: '' } });
    expect(onQueryChange).toHaveBeenLastCalledWith('', 'debounced');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('puts Has the words between Subject and Message body', () => {
    renderPanel();
    const ids = [...document.querySelectorAll('input[id]')].map((input) => input.id);
    const at = (label: string) => ids.indexOf(screen.getByLabelText(label).id);
    expect(at('has_words')).toBe(at('subject') + 1);
    expect(at('message_body')).toBe(at('has_words') + 1);
  });

  it('turns a date range pick into an after date', () => {
    const { onChange } = renderPanel();
    fireEvent.change(screen.getByLabelText('date_within'), { target: { value: 'past_week' } });
    expect(onChange).toHaveBeenLastCalledWith({ dateAfter: daysAgo(7), dateBefore: '' }, 'now');
  });

  it('recognises its own range and offers the two dates for anything else', () => {
    renderPanel({ dateAfter: daysAgo(30) });
    expect((screen.getByLabelText('date_within') as HTMLSelectElement).value).toBe('past_month');
    expect(screen.queryByLabelText('date_after')).toBeNull();
  });

  it('opens the custom range with both dates', () => {
    renderPanel({ dateAfter: '2026-01-01', dateBefore: '2026-02-01' });
    expect((screen.getByLabelText('date_within') as HTMLSelectElement).value).toBe('custom');
    expect((screen.getByLabelText('date_after') as HTMLInputElement).value).toBe('01/01/2026');
  });

  it('shows the custom fields as soon as Custom is picked, before any date is set', () => {
    const { onChange } = renderPanel();
    fireEvent.change(screen.getByLabelText('date_within'), { target: { value: 'custom' } });
    expect(screen.getByLabelText('date_after')).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('sets olderThan presets and clears fixed dates when picked', () => {
    const { onChange } = renderPanel({ dateAfter: '2026-01-01', dateBefore: '2026-02-01' });
    fireEvent.change(screen.getByLabelText('date_within'), { target: { value: 'older_3m' } });
    expect(onChange).toHaveBeenLastCalledWith({ dateAfter: '', dateBefore: '', olderThan: { value: 3, unit: 'months' } }, 'now');
  });

  it('shows amount and unit inputs for Older than... and keeps them open while typing 3', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <SearchFilterPanel
        filters={{ ...DEFAULT_SEARCH_FILTERS, dateAfter: '2026-01-01' }}
        onChange={onChange}
        query=""
        onQueryChange={vi.fn()}
        onClearAll={vi.fn()}
        onDone={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText('date_within'), { target: { value: 'older_custom' } });
    // Choosing Older than... clears the previous fixed dates right away.
    expect(onChange).toHaveBeenLastCalledWith({ dateAfter: '', dateBefore: '' }, 'now');
    const amount = screen.getByLabelText('older_than_amount') as HTMLInputElement;
    const unit = screen.getByLabelText('older_than_unit') as HTMLSelectElement;
    fireEvent.change(amount, { target: { value: '3' } });
    expect(onChange).toHaveBeenLastCalledWith({ dateAfter: '', dateBefore: '', olderThan: { value: 3, unit: 'months' } }, 'debounced');
    // Re-rendering with the emitted 3 months keeps the custom inputs open so the user can keep typing (e.g. 30).
    rerender(
      <SearchFilterPanel
        filters={{ ...DEFAULT_SEARCH_FILTERS, olderThan: { value: 3, unit: 'months' } }}
        onChange={onChange}
        query=""
        onQueryChange={vi.fn()}
        onClearAll={vi.fn()}
        onDone={vi.fn()}
      />,
    );
    expect(screen.getByLabelText('older_than_amount')).toBeTruthy();
    fireEvent.change(unit, { target: { value: 'weeks' } });
    expect(onChange).toHaveBeenLastCalledWith({ dateAfter: '', dateBefore: '', olderThan: { value: 3, unit: 'weeks' } }, 'now');
  });

  it('clears olderThan when switching to Custom range and resets on external clear', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <SearchFilterPanel
        filters={{ ...DEFAULT_SEARCH_FILTERS, olderThan: { value: 2, unit: 'weeks' } }}
        onChange={onChange}
        query=""
        onQueryChange={vi.fn()}
        onClearAll={vi.fn()}
        onDone={vi.fn()}
      />,
    );
    expect((screen.getByLabelText('date_within') as HTMLSelectElement).value).toBe('older_custom');
    expect((screen.getByLabelText('older_than_amount') as HTMLInputElement).value).toBe('2');
    expect((screen.getByLabelText('older_than_unit') as HTMLSelectElement).value).toBe('weeks');

    fireEvent.change(screen.getByLabelText('date_within'), { target: { value: 'custom' } });
    expect(onChange).toHaveBeenLastCalledWith({ olderThan: null }, 'now');
    expect(screen.getByLabelText('date_after')).toBeTruthy();

    rerender(
      <SearchFilterPanel
        filters={{ ...DEFAULT_SEARCH_FILTERS, olderThan: { value: 6, unit: 'months' } }}
        onChange={onChange}
        query=""
        onQueryChange={vi.fn()}
        onClearAll={vi.fn()}
        onDone={vi.fn()}
      />,
    );
    expect((screen.getByLabelText('date_within') as HTMLSelectElement).value).toBe('older_6m');
    rerender(
      <SearchFilterPanel
        filters={DEFAULT_SEARCH_FILTERS}
        onChange={onChange}
        query=""
        onQueryChange={vi.fn()}
        onClearAll={vi.fn()}
        onDone={vi.fn()}
      />,
    );
    expect((screen.getByLabelText('date_within') as HTMLSelectElement).value).toBe('any');
  });

  it('turns a size pick into a lower bound in KB', () => {
    const { onChange } = renderPanel();
    fireEvent.change(screen.getByLabelText('size'), { target: { value: 'mb5' } });
    expect(onChange).toHaveBeenLastCalledWith({ minSizeKb: '5120', maxSizeKb: '' }, 'now');
  });

  it('offers Clear all only when a filter or search text is set', () => {
    renderPanel({}, '  ');
    expect(screen.queryByRole('button', { name: /clear_all/ })).toBeNull();
  });

  it('offers Clear all for search text alone', () => {
    const { onClearAll } = renderPanel({}, 'invoice');
    fireEvent.click(screen.getByRole('button', { name: /clear_all/ }));
    expect(onClearAll).toHaveBeenCalledTimes(1);
  });

  it('clears everything and closes on Search or Enter', () => {
    const { onClearAll, onDone } = renderPanel({ subject: 'invoice' });
    fireEvent.click(screen.getByRole('button', { name: /clear_all/ }));
    expect(onClearAll).toHaveBeenCalledTimes(1);
    fireEvent.submit(screen.getByLabelText('subject').closest('form')!);
    fireEvent.click(screen.getByRole('button', { name: 'search' }));
    expect(onDone).toHaveBeenCalledTimes(2);
  });

  // Save search sat alone on a row under the panel, in another size than Search.
  it('puts the buttons it is given on the Search row', () => {
    render(
      <SearchFilterPanel
        filters={DEFAULT_SEARCH_FILTERS}
        onChange={vi.fn()}
        query=""
        onQueryChange={vi.fn()}
        onClearAll={vi.fn()}
        onDone={vi.fn()}
        footerStart={<button type="button">save search</button>}
      />,
    );
    const save = screen.getByRole('button', { name: 'save search' });
    const search = screen.getByRole('button', { name: 'search' });
    expect(save.closest('form')).not.toBeNull();
    expect(save.parentElement!.parentElement).toBe(search.parentElement);
  });
});
