import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AddressBook, ContactCard } from '@/lib/jmap/types';
import { membersOfGroup } from '@/lib/contacts/merge';
import { useOfflineStore } from '@/lib/offline/state';
import type { ContactsBeforeImport, NotImported } from '@/stores/contact-store';
import { toast } from '@/stores/toast-store';
import { ContactImportDialog } from '../contact-import-dialog';

afterEach(() => {
  useOfflineStore.setState({ browserOffline: false, downServers: [] });
  vi.restoreAllMocks();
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
    const onImport = vi.fn(async (cards: ContactCard[]) => cards.length);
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
    const onImport = vi.fn(async (cards: ContactCard[]) => cards.length);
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
      <ContactImportDialog existingContacts={[]} onImport={async (cards) => cards.length} onClose={onClose} onImported={onImported} initialFile={file()} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'continue' }));
    await screen.findByText('Bob Meyer');
    fireEvent.click(screen.getByRole('button', { name: 'import.import_button' }));
    await waitFor(() => expect(onImported).toHaveBeenCalledWith(2, undefined));
    expect(onClose).toHaveBeenCalled();
    expect(screen.queryByText('import.success')).toBeNull();
  });
});

// A connection lost part way (#2566).
describe('ContactImportDialog when not every contact got through', () => {
  const PEOPLE = ['Ada', 'Ben', 'Cleo'].map((n) => ['BEGIN:VCARD', 'VERSION:3.0', `FN:${n} Berg`, `EMAIL:${n}@example.org`, 'END:VCARD'].join('\r\n')).join('\r\n');
  const partly = (count: number, reason?: string) => vi.fn(async (cards: ContactCard[], _book?: string, onNotImported?: (left: NotImported) => void) => {
    onNotImported?.({ count: cards.length - count, reason });
    return count;
  });
  const importAll = async () => {
    await screen.findByText('Ada Berg');
    fireEvent.click(screen.getByRole('button', { name: 'import.import_button' }));
  };

  it('says on its page how many are missing and to repeat the import', async () => {
    render(<ContactImportDialog existingContacts={[]} onImport={partly(1)} onClose={vi.fn()} initialFile={vcf(PEOPLE)} />);
    await importAll();
    expect(await screen.findByText('import.success')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('import.not_imported. import_again');
  });

  it('says it in a toast when the dialog closes', async () => {
    const error = vi.spyOn(toast, 'error');
    render(<ContactImportDialog existingContacts={[]} onImport={partly(1)} onClose={vi.fn()} onImported={vi.fn()} initialFile={vcf(PEOPLE)} />);
    await importAll();
    await waitFor(() => expect(error).toHaveBeenCalledExactlyOnceWith('import.not_imported', 'import_again'));
  });

  describe('while an account doesn\'t answer', () => {
    const book = (id: string, name: string) => ({ id, name, isDefault: id === 'own', myRights: { mayWrite: true } }) as unknown as AddressBook;
    const ada = { id: 'c-ada', addressBookIds: {}, emails: { e0: { address: 'ada@example.org' } } } as ContactCard;
    /** The contacts, as they are when only the accounts of `books` answer. */
    const from = (contacts: ContactCard[], ...books: string[]): ContactsBeforeImport =>
      ({ contacts, complete: books.length === 2, answered: (id) => books.includes(id ?? 'own'), isOffline: () => useOfflineStore.getState().browserOffline });
    const open = (loadExisting: () => Promise<ContactsBeforeImport>) => {
      const onImport = vi.fn(async (cards: ContactCard[], _book?: string) => cards.length);
      render(<ContactImportDialog existingContacts={[]} loadExisting={loadExisting} onImport={onImport} onClose={vi.fn()} addressBooks={[book('own', 'Own'), book('team', 'Team')]} initialFile={vcf(PEOPLE)} />);
      return onImport;
    };

    it('imports into one that does, and says that duplicates elsewhere may be missing', async () => {
      const onImport = open(async () => from([ada], 'own'));
      expect(await screen.findByTestId('import-not-all-read')).toBeInTheDocument();
      await importAll();
      await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1));
      expect(onImport.mock.calls[0][0]).toHaveLength(2);
      expect(onImport.mock.calls[0][1]).toBe('own');
    });

    it('looks again once its book is chosen, and imports nothing there until it answers', async () => {
      const loadExisting = vi.fn(async () => from([], 'own'));
      const onImport = open(loadExisting);
      await screen.findByText('Ada Berg');
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'team' } });
      await waitFor(() => expect(loadExisting).toHaveBeenCalledTimes(2));
      await importAll();
      expect(await screen.findByText('import.not_loaded')).toBeInTheDocument();
      expect(onImport).not.toHaveBeenCalled();
      loadExisting.mockResolvedValue(from([ada], 'own', 'team'));
      await importAll();
      await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1));
      expect(onImport.mock.calls[0][0]).toHaveLength(2);
      expect(onImport.mock.calls[0][1]).toBe('team');
    });

    it('leaves out a card whose answer was lost, also when the next try goes into another account', async () => {
      const loadExisting = vi.fn(async () => from([], 'own', 'team'));
      const onImport = open(loadExisting);
      onImport.mockImplementationOnce((async (cards: ContactCard[], _book: string, onNotImported: (left: NotImported) => void) => {
        onNotImported({ count: cards.length });
        return 0;
      }) as never);
      await importAll();
      expect(await screen.findByText('import.not_imported')).toBeInTheDocument();
      loadExisting.mockResolvedValue(from([ada], 'own', 'team'));
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'team' } });
      await importAll();
      await waitFor(() => expect(onImport).toHaveBeenCalledTimes(2));
      expect(onImport.mock.lastCall![0]).toHaveLength(2);
    });

    it('keeps what a refused try found, for the book of an account that came back meanwhile', async () => {
      const three = (contacts: ContactCard[], ...answered: string[]): ContactsBeforeImport => ({ ...from(contacts, ...answered), complete: false });
      const loadExisting = vi.fn(async () => three([], 'own'));
      const onImport = vi.fn(async (cards: ContactCard[], _book?: string) => cards.length);
      render(<ContactImportDialog existingContacts={[]} loadExisting={loadExisting} onImport={onImport} onClose={vi.fn()} addressBooks={[book('own', 'Own'), book('down', 'Down'), book('team', 'Team')]} initialFile={vcf(PEOPLE)} />);
      await screen.findByText('Ada Berg');
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'down' } });
      await waitFor(() => expect(loadExisting).toHaveBeenCalledTimes(2));
      loadExisting.mockResolvedValue(three([ada], 'own', 'team'));
      await importAll();
      expect(await screen.findByText('import.not_loaded')).toBeInTheDocument();
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'team' } });
      await importAll();
      await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1));
      expect(onImport.mock.calls[0][0]).toHaveLength(2);
      expect(onImport.mock.calls[0][1]).toBe('team');
    });

    it('says the server is needed while there is no connection to it', async () => {
      const onImport = open(async () => from([]));
      await screen.findByText('Ada Berg');
      useOfflineStore.setState({ browserOffline: true });
      await importAll();
      expect(await screen.findByText('contacts_need_server')).toBeInTheDocument();
      expect(onImport).not.toHaveBeenCalled();
    });

    it('marks what the chosen book turns out to have, and leaves it out', async () => {
      const loadExisting = vi.fn(async () => from([], 'own'));
      const onImport = open(loadExisting);
      await screen.findByText('Ada Berg');
      loadExisting.mockResolvedValue(from([ada], 'own', 'team'));
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'team' } });
      expect(await screen.findByText('import.duplicate')).toBeInTheDocument();
      expect(screen.queryByTestId('import-not-all-read')).toBeNull();
      await importAll();
      await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1));
      expect(onImport.mock.calls[0][0]).toHaveLength(2);
    });
  });

  it('gives the server\'s reason instead when it refused them', async () => {
    const error = vi.spyOn(toast, 'error');
    render(<ContactImportDialog existingContacts={[]} onImport={partly(1, 'Address book full')} onClose={vi.fn()} onImported={vi.fn()} initialFile={vcf(PEOPLE)} />);
    await importAll();
    await waitFor(() => expect(error).toHaveBeenCalledExactlyOnceWith('import.not_imported', 'Address book full'));
  });

  it('stays open when none got through, and leaves out on the next try what is there after all', async () => {
    const onImported = vi.fn();
    const onImport = partly(0);
    let brokeOff = false;
    const before = (contacts: ContactCard[]): ContactsBeforeImport => ({ contacts, complete: true, answered: () => !brokeOff, isOffline: () => false });
    const loadExisting = vi.fn(async () => before([]));
    render(<ContactImportDialog existingContacts={[]} loadExisting={loadExisting} onImport={onImport} onClose={vi.fn()} onImported={onImported} initialFile={vcf(PEOPLE)} />);
    await importAll();
    expect(await screen.findByText('import.not_imported')).toBeInTheDocument();
    expect(onImported).not.toHaveBeenCalled();

    brokeOff = true;
    loadExisting.mockImplementation(async () => {
      brokeOff = false;
      return before([{ id: 'c-ada', addressBookIds: {}, emails: { e0: { address: 'ada@example.org' } } }]);
    });
    onImport.mockImplementation(async (cards) => cards.length);
    await importAll();
    await waitFor(() => expect(onImported).toHaveBeenCalledWith(3, undefined));
    expect(onImport.mock.lastCall![0]).toHaveLength(2);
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
    render(<ContactImportDialog existingContacts={[]} onImport={async (c) => c.length} onClose={vi.fn()} initialFile={file()} addressBooks={books} />);
    fireEvent.click(await screen.findByRole('button', { name: 'continue' }));
    await screen.findByText('Anna Schmidt');
    const options = screen.getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(expect.arrayContaining(['Personal', 'Work']));
    expect(options).not.toContain('Trusted Senders');
  });

  it('offers to update the contact a row matches instead of skipping it', async () => {
    const onImport = vi.fn(async (cards: ContactCard[]) => cards.length);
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
    await waitFor(() => expect(onImported).toHaveBeenCalledWith(1, undefined));
    expect(onImport).not.toHaveBeenCalled();
    expect(onUpdateExisting).toHaveBeenCalledWith([expect.objectContaining({ existingId: 'c-anna' })]);
    const card = onUpdateExisting.mock.calls[0][0][0].card;
    expect(Object.values(card.phones ?? {})[0]?.number).toBe('+49 170 1234567');
  });

  it('updates a duplicate discovered on re-check instead of silently skipping it', async () => {
    const existingBob: ContactCard = {
      id: 'c-bob',
      addressBookIds: { b2: true },
      name: { components: [{ kind: 'given', value: 'Bob' }, { kind: 'surname', value: 'Meyer' }], isOrdered: true },
      emails: { e0: { address: 'bob@example.org' } },
    };
    const two = [
      'First Name,Last Name,E-mail Address,Mobile Phone',
      'Anna,Schmidt,anna@example.org,+49 170 1234567',
      'Bob,Meyer,bob@example.org,+49 170 7654321',
      '',
    ].join('\r\n');
    const twoFile = new File([two], 'two.csv', { type: 'text/csv' });
    const loadExisting = vi.fn(async (): Promise<ContactsBeforeImport> => ({
      contacts: [anna], complete: false, answered: (id?: string) => id === 'b1', isOffline: () => false,
    }));
    const onImport = vi.fn(async (cards: ContactCard[]) => cards.length);
    const onUpdateExisting = vi.fn(async (pairs: Array<{ existingId: string; card: ContactCard }>) => pairs.length);
    const onImported = vi.fn();
    render(
      <ContactImportDialog
        existingContacts={[anna]} loadExisting={loadExisting} onImport={onImport} onClose={vi.fn()}
        initialFile={twoFile} addressBooks={books} onImported={onImported} onUpdateExisting={onUpdateExisting}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'continue' }));
    await screen.findByText('Bob Meyer');
    // Pick Update existing (Anna is already known), then switch to Work whose load failed earlier.
    fireEvent.click(screen.getByRole('radio', { name: 'dupes_update' }));
    // Keep Work unanswered on select so handleImport has to re-read before importing.
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'b2' } });
    await waitFor(() => expect(loadExisting).toHaveBeenCalledTimes(2));
    // Now Work answers on Import, revealing Bob already exists there.
    loadExisting.mockResolvedValueOnce({
      contacts: [anna, existingBob], complete: true, answered: () => true, isOffline: () => false,
    });
    fireEvent.click(screen.getByRole('button', { name: 'import.import_button' }));
    await waitFor(() => expect(onImported).toHaveBeenCalledWith(2, 'b2'));
    expect(onImport).not.toHaveBeenCalled();
    expect(onUpdateExisting).toHaveBeenCalledWith([
      expect.objectContaining({ existingId: 'c-anna' }),
      expect.objectContaining({ existingId: 'c-bob' }),
    ]);
  });

  const groupVcf = [
    'BEGIN:VCARD',
    'VERSION:4.0',
    'UID:urn:uuid:uid-team',
    'KIND:group',
    'FN:Team',
    'MEMBER:urn:uuid:uid-exported-anna',
    'MEMBER:urn:uuid:uid-exported-bob',
    'END:VCARD',
    'BEGIN:VCARD',
    'VERSION:4.0',
    'UID:urn:uuid:uid-exported-anna',
    'FN:Anna Schmidt',
    'EMAIL:anna@example.org',
    'END:VCARD',
    'BEGIN:VCARD',
    'VERSION:4.0',
    'UID:urn:uuid:uid-exported-bob',
    'FN:Bob Meyer',
    'EMAIL:bob@example.org',
    'END:VCARD',
  ].join('\r\n');

  it('points an imported group at an existing contact matched by email under another uid', async () => {
    const existingAnna: ContactCard = { ...anna, uid: 'uid-existing-anna' };
    const onImport = vi.fn(async (cards: ContactCard[]) => cards.length);
    render(
      <ContactImportDialog
        existingContacts={[existingAnna]}
        onImport={onImport}
        onClose={vi.fn()}
        initialFile={new File([groupVcf], 'team.vcf', { type: 'text/vcard' })}
      />,
    );
    await screen.findByText('Team');
    fireEvent.click(screen.getByRole('button', { name: 'import.import_button' }));
    await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1));

    const imported = onImport.mock.calls[0][0];
    expect(imported).toHaveLength(2);
    const [importedGroup, importedBob] = imported;
    expect(importedGroup.kind).toBe('group');
    expect(membersOfGroup(importedGroup, [existingAnna, importedBob]).map((c) => c.id)).toEqual(['c-anna', importedBob.id]);
  });

  it.each(['work', 'shared'])('resolves members in the selected %s book even when another login has the same email', async (destination) => {
    const work = { ...anna, uid: 'work-anna', localAccountId: 'work' };
    const personal = { ...anna, id: 'personal-anna', uid: 'personal-anna', localAccountId: 'personal' };
    const contacts = [work, personal];
    const books = [
      { id: 'work', name: 'Work', localAccountId: 'work', isDefault: true },
      { id: 'shared', name: 'Shared', localAccountId: 'work', isShared: true, accountId: 'team' },
    ] as AddressBook[];
    const onImport = vi.fn(async (cards: ContactCard[]) => cards.length);
    render(<ContactImportDialog
      addressBooks={books} existingContacts={contacts} initialFile={vcf(groupVcf)}
      loadExisting={async () => ({ contacts, complete: true, answered: () => true, isOffline: () => false })}
      onImport={onImport} onClose={vi.fn()}
    />);
    await screen.findByText('Team');
    if (destination === 'shared') fireEvent.change(screen.getByRole('combobox'), { target: { value: destination } });
    fireEvent.click(screen.getByRole('button', { name: 'import.import_button' }));
    await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1));

    const [group, ...members] = onImport.mock.calls[0][0];
    const owner = { localAccountId: 'work', accountId: destination === 'shared' ? 'team' : 'own' };
    expect(members).toHaveLength(destination === 'shared' ? 2 : 1);
    const resolved = membersOfGroup({ ...group, ...owner }, [
      { ...work, accountId: 'own' }, personal, ...members.map((c) => ({ ...c, ...owner })),
    ]);
    expect(resolved.map((c) => Object.values(c.emails!)[0].address)).toEqual(['anna@example.org', 'bob@example.org']);
  });
});
