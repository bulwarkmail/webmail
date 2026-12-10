import { render, screen, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { SignatureEditor, signatureBytes } from '../signature-editor';
import { useSettingsStore } from '@/stores/settings-store';

// The signature field of an address: the composer's formatting editor, its
// plain-text part generated, "Edit as HTML" only with advanced settings on,
// a size line once the server refused a size, and a plain text box for
// someone who writes plain text only. Saving: addresses-section.test.tsx.

// The editor hands the field its HTML as typed.
vi.mock('@/components/email/rich-text-editor', () => ({
  RichTextEditor: ({ content, onChange }: { content: string; onChange: (html: string) => void }) => (
    <textarea data-testid="signature-rich-editor" value={content} onChange={(e) => onChange(e.target.value)} />
  ),
}));

const editor = () => screen.getByTestId('signature-rich-editor') as HTMLTextAreaElement;

afterEach(() => {
  useSettingsStore.setState({ showAdvancedSettings: false });
});

describe('the signature field', () => {
  it('is one formatted field whose change carries a plain text made from it', () => {
    const onChange = vi.fn();
    render(<SignatureEditor html="" text="" plainOnly={false} onChange={onChange} />);
    expect(screen.queryByLabelText('html_source_label')).toBeNull();
    expect(screen.getByText('signature_label')).toBeInTheDocument();
    fireEvent.change(editor(), { target: { value: '<p>Ann Lee</p><p><a href="https://ann.example">ann.example</a></p>' } });
    const change = onChange.mock.calls[0][0];
    expect(change.htmlSignature).toBe('<p>Ann Lee</p><p><a href="https://ann.example">ann.example</a></p>');
    expect(change.textSignature).toMatch(/^Ann Lee\s+ann\.example/);
  });

  it('opens a text-only signature in the editor', () => {
    render(<SignatureEditor html="" text={'Cheers,\nAnn'} plainOnly={false} onChange={vi.fn()} />);
    expect(editor().value).toBe('<p>Cheers,<br>Ann</p>');
  });

  it('offers Edit as HTML only with advanced settings on', () => {
    const { unmount } = render(<SignatureEditor html="<p>Ann</p>" text="Ann" plainOnly={false} onChange={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'edit_as_html' })).toBeNull();
    unmount();

    useSettingsStore.setState({ showAdvancedSettings: true });
    const onChange = vi.fn();
    render(<SignatureEditor html="<p>Ann</p>" text="Ann" plainOnly={false} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'edit_as_html' }));
    const source = screen.getByLabelText('html_source_label') as HTMLTextAreaElement;
    expect(source.value).toBe('<p>Ann</p>');
    fireEvent.change(source, { target: { value: '<p>Ann <i>Lee</i></p>' } });
    expect(onChange.mock.calls[0][0]).toMatchObject({ htmlSignature: '<p>Ann <i>Lee</i></p>', textSignature: expect.stringMatching(/^Ann\s+Lee$/) });
  });

  // #2032: the server's limit is learnt from its refusal, not fixed at 2047 bytes.
  it('shows no size line until the server refused a size, then while it is as long or longer', () => {
    const long = `<p>${'a'.repeat(3000)}</p>`;
    const { rerender } = render(<SignatureEditor html={long} text="" plainOnly={false} onChange={vi.fn()} />);
    expect(screen.queryByTestId('signature-size')).toBeNull();
    const refused = signatureBytes(long, '', false);
    rerender(<SignatureEditor html={long} text="" plainOnly={false} refusedBytes={refused} onChange={vi.fn()} />);
    expect(screen.getByTestId('signature-size').textContent).toMatch(/^signature_refused/);
    rerender(<SignatureEditor html={`<p>${'a'.repeat(1000)}</p>`} text="" plainOnly={false} refusedBytes={refused} onChange={vi.fn()} />);
    expect(screen.queryByTestId('signature-size')).toBeNull();
  });

  it('is a plain text box for someone who writes plain text only, which leaves the HTML alone', () => {
    const onChange = vi.fn();
    render(<SignatureEditor html="<p><b>Ann</b></p>" text="Ann" plainOnly onChange={onChange} />);
    expect(screen.queryByTestId('signature-rich-editor')).toBeNull();
    const box = screen.getByLabelText('signature_plain_label') as HTMLTextAreaElement;
    expect(box.value).toBe('Ann');
    fireEvent.change(box, { target: { value: 'Ann Lee' } });
    expect(onChange).toHaveBeenCalledWith({ textSignature: 'Ann Lee' });
  });

  it('draws what it is given beside the label', () => {
    render(<SignatureEditor html="" text="" plainOnly={false} onChange={vi.fn()} labelAction={<select aria-label="use_label" />} />);
    expect(screen.getByLabelText('use_label')).toBeInTheDocument();
  });
});
