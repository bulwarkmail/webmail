import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AddressBook, ContactCard } from '@/lib/jmap/types';
import { useOfflineStore } from '@/lib/offline/state';

// Keys, and the values passed with them, so counts can be told apart.
vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).keysWithValues());

import { ContactImportDialog } from '../contact-import-dialog';

afterEach(() => {
  useOfflineStore.setState({ browserOffline: false, downServers: [] });
});

// A .vcf opened from the OS: it parses in the browser, also without a connection.

const VCARD = ['BEGIN:VCARD', 'VERSION:3.0', 'FN:Ada Lovelace', 'EMAIL:ada@example.org', 'END:VCARD', ''].join('\r\n');
const vcf = (body = VCARD) => {
  const file = new File([body], 'people.vcf', { type: 'text/vcard' });
  // jsdom's File has no text().
  if (typeof file.text !== 'function') Object.defineProperty(file, 'text', { value: async () => body });
  return file;
};

describe('ContactImportDialog with an initial file', () => {
  it('parses it at once and offers the cards', async () => {
    render(<ContactImportDialog existingContacts={[]} onImport={vi.fn()} onClose={vi.fn()} initialFile={vcf()} />);
    expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
  });

  it('parses it offline as well', async () => {
    useOfflineStore.setState({ browserOffline: true });
    render(<ContactImportDialog existingContacts={[]} onImport={vi.fn()} onClose={vi.fn()} initialFile={vcf()} />);
    expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
  });

  it('applies the size limit to it', async () => {
    const big = new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'big.vcf');
    render(<ContactImportDialog existingContacts={[]} onImport={vi.fn()} onClose={vi.fn()} initialFile={big} />);
    expect(await screen.findByText('import.file_too_large')).toBeInTheDocument();
  });

  it('shows a file input that takes .csv without one', () => {
    const { container } = render(<ContactImportDialog existingContacts={[]} onImport={vi.fn()} onClose={vi.fn()} />);
    expect(container.ownerDocument.querySelector('input[type="file"]')?.getAttribute('accept')).toContain('.csv');
    expect(screen.queryByText('Ada Lovelace')).toBeNull();
  });

  it('says the server is needed when the import fails offline', async () => {
    const onImport = vi.fn(async () => {
      useOfflineStore.setState({ browserOffline: true });
      throw new TypeError('Failed to fetch');
    });
    render(<ContactImportDialog existingContacts={[]} onImport={onImport} onClose={vi.fn()} initialFile={vcf()} />);
    await screen.findByText('Ada Lovelace');
    fireEvent.click(screen.getByRole('button', { name: 'import.import_button' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('contacts_need_server'));
  });

  it('calls a failed import failed while online', async () => {
    const onImport = vi.fn(async () => { throw new Error('server said no'); });
    render(<ContactImportDialog existingContacts={[]} onImport={onImport} onClose={vi.fn()} initialFile={vcf()} />);
    await screen.findByText('Ada Lovelace');
    fireEvent.click(screen.getByRole('button', { name: 'import.import_button' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('import.failed'));
  });
});

// pim-11: a CSV from Outlook or Google goes through a column step, then the
// usual preview with the duplicate check, into the address book chosen.

const OUTLOOK_DE = [
  '"Vorname";"Nachname";"Firma";"E-Mail-Adresse";"E-Mail-Typ";"Mobiltelefon";"Privat"',
  '"Jürgen";"Beispiel";"Muster GmbH";"juergen@example.de";"SMTP";"+49 170 1111111";"Aus"',
  '"Ada";"Lovelace";"";"ada@example.org";"SMTP";"";"Aus"',
  '',
].join('\r\n');

/** German Outlook's bytes: Windows-1252, so "ü" is one byte. */
function cp1252File(text: string, name = 'kontakte.csv'): File {
  const bytes = Uint8Array.from([...text].map((ch) => ch.charCodeAt(0)));
  return new File([bytes], name, { type: 'text/csv' });
}

describe('ContactImportDialog with a CSV file', () => {
  const books = [
    { id: 'b-personal', name: 'Personal', isDefault: true },
    { id: 'b-work', name: 'Work' },
  ] as AddressBook[];
  const existing: ContactCard[] = [{ id: 'x', addressBookIds: {}, emails: { e: { address: 'ada@example.org' } } }];

  it('asks for the columns, then previews the cards and imports them into the book chosen', async () => {
    const onImport = vi.fn(async (cards: ContactCard[]) => ({ imported: cards.length, failed: 0 }));
    render(
      <ContactImportDialog
        existingContacts={existing}
        onImport={onImport}
        onClose={vi.fn()}
        initialFile={cp1252File(OUTLOOK_DE)}
        addressBooks={books}
        defaultAddressBookId="b-work"
      />,
    );

    const table = await screen.findByTestId('csv-columns');
    // Each column with an example and a field: known ones matched, the rest left out.
    expect(within(table).getByText('Jürgen')).toBeInTheDocument();
    expect(within(table).getByRole('combobox', { name: 'Vorname' })).toHaveValue('name.given');
    expect(within(table).getByRole('combobox', { name: 'E-Mail-Adresse' })).toHaveValue('email');
    expect(within(table).getByRole('combobox', { name: 'E-Mail-Typ' })).toHaveValue('skip');
    expect(within(table).getByRole('combobox', { name: 'Privat' })).toHaveValue('skip');
    // The user leaves out the company.
    fireEvent.change(within(table).getByRole('combobox', { name: 'Firma' }), { target: { value: 'skip' } });
    fireEvent.click(screen.getByRole('button', { name: 'continue' }));

    expect(await screen.findByText('Jürgen Beispiel')).toBeInTheDocument();
    // The existing address is marked as a duplicate and not ticked.
    expect(screen.getByText('import.duplicate')).toBeInTheDocument();
    expect(screen.getByRole('combobox')).toHaveValue('b-work');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'b-personal' } });
    fireEvent.click(screen.getByRole('button', { name: 'import.import_button' }));

    await waitFor(() => expect(onImport).toHaveBeenCalled());
    const [cards, bookId] = onImport.mock.calls[0] as unknown as [ContactCard[], string];
    expect(bookId).toBe('b-personal');
    expect(cards).toHaveLength(1);
    expect(cards[0].name?.components).toEqual([{ kind: 'given', value: 'Jürgen' }, { kind: 'surname', value: 'Beispiel' }]);
    expect(Object.values(cards[0].phones ?? {})).toEqual([{ number: '+49 170 1111111', features: { mobile: true } }]);
    expect(cards[0].organizations).toBeUndefined();
  });

  it('goes back from the preview to the columns', async () => {
    render(<ContactImportDialog existingContacts={[]} onImport={vi.fn()} onClose={vi.fn()} initialFile={cp1252File(OUTLOOK_DE)} />);
    await screen.findByTestId('csv-columns');
    fireEvent.click(screen.getByRole('button', { name: 'continue' }));
    await screen.findByText('Ada Lovelace');
    fireEvent.click(screen.getByRole('button', { name: 'back' }));
    expect(await screen.findByTestId('csv-columns')).toBeInTheDocument();
  });

  it('cannot continue with every column left out', async () => {
    render(<ContactImportDialog existingContacts={[]} onImport={vi.fn()} onClose={vi.fn()} initialFile={cp1252File('Foo,Bar\r\n1,2\r\n')} />);
    await screen.findByTestId('csv-columns');
    expect(screen.getByRole('button', { name: 'continue' })).toBeDisabled();
    expect(screen.getByText('no_columns')).toBeInTheDocument();
  });
});

// pim-p2-15 (2026-11-04): a CSV with the same address on two rows imported both,
// and the import ended in a dialog page that only had Close.
describe('ContactImportDialog, pass 2', () => {
  const CSV = [
    'First Name,Last Name,E-mail Address',
    'Anna,Schmidt,anna@example.org',
    'Bob,Meyer,bob@example.org',
    'Anna,Schmidt,ANNA@example.org',
    '',
  ].join('\r\n');
  const file = () => new File([CSV], 'contacts-export.csv', { type: 'text/csv' });

  it('marks the second row with the same address as a duplicate, and imports the rest', async () => {
    const onImport = vi.fn(async (cards: ContactCard[]) => ({ imported: cards.length, failed: 0 }));
    render(<ContactImportDialog existingContacts={[]} onImport={onImport} onClose={vi.fn()} initialFile={file()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'continue' }));
    expect(await screen.findByText('Bob Meyer')).toBeInTheDocument();
    expect(screen.getAllByText('import.duplicate')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'import.import_button' }));
    await waitFor(() => expect(onImport).toHaveBeenCalled());
    const cards = onImport.mock.calls[0][0] as ContactCard[];
    expect(cards.map((c) => Object.values(c.emails ?? {})[0]?.address)).toEqual(['anna@example.org', 'bob@example.org']);
  });

  it('closes when done and leaves the word to the caller', async () => {
    const onClose = vi.fn();
    const onImported = vi.fn();
    render(
      <ContactImportDialog existingContacts={[]} onImport={async (cards) => ({ imported: cards.length, failed: 0 })} onClose={onClose} onImported={onImported} initialFile={file()} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'continue' }));
    await screen.findByText('Bob Meyer');
    fireEvent.click(screen.getByRole('button', { name: 'import.import_button' }));
    await waitFor(() => expect(onImported).toHaveBeenCalledWith({ imported: 2, failed: 0 }, undefined));
    expect(onClose).toHaveBeenCalled();
    expect(screen.queryByText('import.success')).toBeNull();
  });
});

// pim-p3-15: "Import into" offered the hidden Trusted Senders book, and a file
// whose every row was already in Contacts had nothing to do but Cancel.
describe('ContactImportDialog, pass 3 (pim-p3-15)', () => {
  const CSV = [
    'First Name,Last Name,E-mail Address,Mobile Phone',
    'Anna,Schmidt,anna@example.org,+49 170 1234567',
    '',
  ].join('\r\n');
  const file = () => new File([CSV], 'contacts-export.csv', { type: 'text/csv' });

  const anna: ContactCard = {
    id: 'c-anna',
    addressBookIds: { b1: true },
    name: { components: [{ kind: 'given', value: 'Anna' }, { kind: 'surname', value: 'Schmidt' }], isOrdered: true },
    emails: { e0: { address: 'anna@example.org' } },
  };

  const books = [
    { id: 'b1', name: 'Personal', isDefault: true },
    { id: 'b2', name: 'Work' },
    { id: 'b3', name: 'Trusted Senders' },
  ] as unknown as AddressBook[];

  it('leaves the Trusted Senders book out of "Import into"', async () => {
    render(<ContactImportDialog existingContacts={[]} onImport={async (c) => ({ imported: c.length, failed: 0 })} onClose={vi.fn()} initialFile={file()} addressBooks={books} />);
    fireEvent.click(await screen.findByRole('button', { name: 'continue' }));
    await screen.findByText('Anna Schmidt');
    const options = screen.getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(expect.arrayContaining(['Personal', 'Work']));
    expect(options).not.toContain('Trusted Senders');
  });

  it('offers to update the contact a row matches instead of skipping it', async () => {
    const onImport = vi.fn(async (cards: ContactCard[]) => ({ imported: cards.length, failed: 0 }));
    const onUpdateExisting = vi.fn(async (pairs: Array<{ existingId: string; card: ContactCard }>) => pairs.length);
    const onImported = vi.fn();
    render(
      <ContactImportDialog
        existingContacts={[anna]} onImport={onImport} onClose={vi.fn()} initialFile={file()}
        onImported={onImported} onUpdateExisting={onUpdateExisting}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'continue' }));
    await screen.findByText('Anna Schmidt');
    // Every row is a duplicate: nothing is ticked yet.
    expect(screen.getByRole('button', { name: 'import.import_button' })).toBeDisabled();

    fireEvent.click(screen.getByRole('radio', { name: 'dupes_update' }));
    expect(screen.getByText('dupes_updates')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'import.import_button' }));
    await waitFor(() => expect(onImported).toHaveBeenCalledWith({ imported: 1, failed: 0 }, undefined));
    expect(onImport).not.toHaveBeenCalled();
    expect(onUpdateExisting).toHaveBeenCalledWith([expect.objectContaining({ existingId: 'c-anna' })]);
    const card = onUpdateExisting.mock.calls[0][0][0].card;
    expect(Object.values(card.phones ?? {})[0]?.number).toBe('+49 170 1234567');
  });
});

// #2566: an import that stopped part way said only how many contacts went in.
describe('ContactImportDialog partial import result', () => {
  const CSV = [
    'First Name,Last Name,E-mail Address',
    'Anna,Schmidt,anna@example.org',
    'Bob,Meyer,bob@example.org',
    'Cara,Weber,cara@example.org',
    '',
  ].join('\r\n');
  const file = () => new File([CSV], 'contacts-export.csv', { type: 'text/csv' });

  it('keeps the usual message when every contact was imported', async () => {
    render(
      <ContactImportDialog existingContacts={[]} onImport={async (cards) => ({ imported: cards.length, failed: 0 })} onClose={vi.fn()} initialFile={file()} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'continue' }));
    await screen.findByText('Cara Weber');
    fireEvent.click(screen.getByRole('button', { name: 'import.import_button' }));
    expect(await screen.findByText('import.success 3')).toBeInTheDocument();
    expect(screen.queryByText('import.retry_failed')).toBeNull();
  });

  it('says how many failed and how to add them by importing the file again', async () => {
    render(
      <ContactImportDialog existingContacts={[]} onImport={async () => ({ imported: 2, failed: 1 })} onClose={vi.fn()} initialFile={file()} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'continue' }));
    await screen.findByText('Cara Weber');
    fireEvent.click(screen.getByRole('button', { name: 'import.import_button' }));
    expect(await screen.findByText('import.partial 2 1')).toBeInTheDocument();
    expect(screen.getByText('import.retry_failed')).toBeInTheDocument();
  });

  it('hands the failed count to the caller that shows the toast', async () => {
    const onImported = vi.fn();
    const onClose = vi.fn();
    render(
      <ContactImportDialog
        existingContacts={[]}
        onImport={async () => ({ imported: 2, failed: 1 })}
        onClose={onClose}
        onImported={onImported}
        initialFile={file()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'continue' }));
    await screen.findByText('Cara Weber');
    fireEvent.click(screen.getByRole('button', { name: 'import.import_button' }));
    await waitFor(() => expect(onImported).toHaveBeenCalledWith({ imported: 2, failed: 1 }, undefined));
    expect(onClose).toHaveBeenCalled();
  });

  it('counts an existing contact that could not be updated as failed too', async () => {
    const anna: ContactCard = {
      id: 'c-anna',
      addressBookIds: { b1: true },
      name: { components: [{ kind: 'given', value: 'Anna' }, { kind: 'surname', value: 'Schmidt' }], isOrdered: true },
      emails: { e0: { address: 'anna@example.org' } },
    };
    const onImport = vi.fn(async (cards: ContactCard[]) => ({ imported: cards.length, failed: 0 }));
    const onUpdateExisting = vi.fn(async () => 0);
    render(
      <ContactImportDialog
        existingContacts={[anna]}
        onImport={onImport}
        onClose={vi.fn()}
        initialFile={file()}
        onUpdateExisting={onUpdateExisting}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'continue' }));
    await screen.findByText('Cara Weber');
    fireEvent.click(screen.getByRole('radio', { name: 'dupes_update' }));
    fireEvent.click(screen.getByRole('button', { name: 'import.import_button' }));
    // Two new contacts went in; the existing one that could not be updated did not.
    expect(await screen.findByText('import.partial 2 1')).toBeInTheDocument();
    expect(onImport).toHaveBeenCalledTimes(1);
    expect(onUpdateExisting).toHaveBeenCalledWith([expect.objectContaining({ existingId: 'c-anna' })]);
  });
});
