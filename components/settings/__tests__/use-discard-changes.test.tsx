import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useDiscardChanges } from '../use-discard-changes';

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('@/i18n/catalog-ready', () => ({ isFullCatalogReady: () => true, waitForFullCatalog: async () => {} }));

const answers: boolean[] = [];

/** A page that stays while the form in it comes and goes. */
function Host() {
  const [form, setForm] = useState(true);
  const { confirmDiscard, buttonRow } = useDiscardChanges();
  return (
    <>
      <button onClick={() => { void confirmDiscard(form).then((yes) => answers.push(yes)); }}>close</button>
      {form && <form onSubmit={(e) => { e.preventDefault(); setForm(false); }}>{buttonRow(<button>save</button>)}</form>}
    </>
  );
}

describe('useDiscardChanges', () => {
  it('forgets its question when the form is saved with Enter while it asks', async () => {
    render(<Host />);
    const close = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'close' })); });
    await close();
    expect(screen.getByRole('group')).toHaveTextContent('unsaved_changes');
    fireEvent.submit(document.querySelector('form')!);
    await waitFor(() => expect(answers).toEqual([false]));
    // Nothing unsaved is left: the page closes on the first click.
    await close();
    expect(answers).toEqual([false, true]);
  });
});
