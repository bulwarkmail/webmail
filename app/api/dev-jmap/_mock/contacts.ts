import { ACCOUNT_ID, matchesFilter, matchesText, nextState, type MethodArgs, type MethodHandler, type MethodResult } from './protocol';

// ---------------------------------------------------------------------------
// Address Books & Contacts
// ---------------------------------------------------------------------------

const addressBooks: Array<Record<string, unknown> & { id: string; name: string }> = [
  { id: 'ab-1', name: 'Personal', isDefault: true },
  { id: 'ab-2', name: 'Work', isDefault: false },
];

// Profile photos served straight from randomuser.me's CDN; the API at
// https://randomuser.me/api/ also returns these portrait URLs, but for a
// fixed mock dataset we link them directly to keep things offline-friendly.
// See https://randomuser.me/documentation#howto
const PORTRAIT = (gender: 'men' | 'women', n: number) => `https://randomuser.me/api/portraits/${gender}/${n}.jpg`;

const contacts = [
  // --- Personal address book ---
  { id: 'contact-001', uid: 'urn:uuid:c0000001-0000-0000-0000-000000000001', addressBookIds: { 'ab-1': true }, kind: 'individual',
    name: { components: [{ kind: 'given', value: 'Sophie' }, { kind: 'surname', value: 'Müller' }] },
    emails: { e1: { address: 'sophie@eurotech.example' } },
    phones: { p1: { number: '+49 30 8844 2200' } },
    organizations: { o1: { name: 'EuroTech GmbH' } },
    addresses: { a1: { street: [{ value: 'Kurfürstendamm 42' }], locality: 'Berlin', region: '', country: 'Germany', postcode: '10719' } },
    notes: { n1: { note: 'Frontend lead at EuroTech. Reviews quickly, comments at length.' } },
    media: { photo1: { kind: 'photo' as const, uri: PORTRAIT('women', 14), mediaType: 'image/jpeg' } },
  },
  { id: 'contact-002', uid: 'urn:uuid:c0000002-0000-0000-0000-000000000002', addressBookIds: { 'ab-1': true }, kind: 'individual',
    name: { components: [{ kind: 'given', value: 'Pierre' }, { kind: 'surname', value: 'Dubois' }] },
    emails: { e1: { address: 'pierre@dubois.example' } },
    phones: { p1: { number: '+33 1 42 68 53 00' } },
    organizations: { o1: { name: 'Dubois Consulting' } },
    addresses: { a1: { street: [{ value: '42 Rue de Rivoli' }], locality: 'Paris', country: 'France', postcode: '75001' } },
    notes: { n1: { note: 'Product manager. Would rather have a call than a thread.' } },
    media: { photo1: { kind: 'photo' as const, uri: PORTRAIT('men', 23), mediaType: 'image/jpeg' } },
  },
  { id: 'contact-003', uid: 'urn:uuid:c0000003-0000-0000-0000-000000000003', addressBookIds: { 'ab-1': true }, kind: 'individual',
    name: { components: [{ kind: 'given', value: 'Chiara' }, { kind: 'surname', value: 'Rossi' }] },
    emails: { e1: { address: 'chiara@rossi.example' } },
    phones: { p1: { number: '+39 02 7634 5678' } },
    organizations: { o1: { name: 'Rossi Design Studio' } },
    addresses: { a1: { street: [{ value: 'Via Montenapoleone 8' }], locality: 'Milano', country: 'Italy', postcode: '20121' } },
    notes: { n1: { note: 'UX designer. Sends mockups as PDFs and will not be talked out of it.' } },
    media: { photo1: { kind: 'photo' as const, uri: PORTRAIT('women', 40), mediaType: 'image/jpeg' } },
  },
  { id: 'contact-004', uid: 'urn:uuid:c0000004-0000-0000-0000-000000000004', addressBookIds: { 'ab-1': true }, kind: 'individual',
    name: { components: [{ kind: 'given', value: 'Karel' }, { kind: 'surname', value: 'de Vries' }] },
    emails: { e1: { address: 'karel@devries.example' } },
    phones: { p1: { number: '+31 20 555 0142' } },
    addresses: { a1: { street: [{ value: 'Herengracht 142' }], locality: 'Amsterdam', country: 'Netherlands', postcode: '1015 BN' } },
    notes: { n1: { note: 'Backend developer. Filed half of our open issues, most of them valid.' } },
    media: { photo1: { kind: 'photo' as const, uri: PORTRAIT('men', 45), mediaType: 'image/jpeg' } },
  },
  { id: 'contact-005', uid: 'urn:uuid:c0000005-0000-0000-0000-000000000005', addressBookIds: { 'ab-1': true }, kind: 'individual',
    name: { components: [{ kind: 'given', value: 'Lars' }, { kind: 'surname', value: 'Johansson' }] },
    emails: { e1: { address: 'lars.johansson@fjord-systems.example' } },
    phones: { p1: { number: '+46 8 123 456 78' } },
    organizations: { o1: { name: 'Fjord Systems AB' } },
    addresses: { a1: { street: [{ value: 'Drottninggatan 42' }], locality: 'Stockholm', country: 'Sweden', postcode: '111 51' } },
    notes: { n1: { note: 'Tech lead in Stockholm. Nothing after 15:00 his time.' } },
    media: { photo1: { kind: 'photo' as const, uri: PORTRAIT('men', 61), mediaType: 'image/jpeg' } },
  },
  { id: 'contact-006', uid: 'urn:uuid:c0000006-0000-0000-0000-000000000006', addressBookIds: { 'ab-1': true }, kind: 'individual',
    name: { components: [{ kind: 'given', value: 'Élise' }, { kind: 'surname', value: 'Moreau' }] },
    emails: { e1: { address: 'elise.moreau@fjord-systems.example' } },
    phones: { p1: { number: '+33 6 12 34 56 78' } },
    organizations: { o1: { name: 'Fjord Systems AB' } },
    addresses: { a1: { street: [{ value: '15 Boulevard Saint-Germain' }], locality: 'Paris', country: 'France', postcode: '75005' } },
    notes: { n1: { note: 'Backend developer, remote from Paris. Overlaps with Stockholm until 17:00.' } },
    media: { photo1: { kind: 'photo' as const, uri: PORTRAIT('women', 29), mediaType: 'image/jpeg' } },
  },
  { id: 'contact-007', uid: 'urn:uuid:c0000007-0000-0000-0000-000000000007', addressBookIds: { 'ab-1': true }, kind: 'individual',
    name: { components: [{ kind: 'given', value: 'Francesco' }, { kind: 'surname', value: 'Bianchi' }] },
    emails: { e1: { address: 'francesco@bianchi.example' } },
    phones: { p1: { number: '+39 06 9876 5432' } },
    addresses: { a1: { street: [{ value: 'Via dei Condotti 22' }], locality: 'Roma', country: 'Italy', postcode: '00187' } },
    notes: { n1: { note: 'Old university friend. Runs a bookshop in Rome and still argues about type systems.' } },
    media: { photo1: { kind: 'photo' as const, uri: PORTRAIT('men', 72), mediaType: 'image/jpeg' } },
  },
  { id: 'contact-008', uid: 'urn:uuid:c0000008-0000-0000-0000-000000000008', addressBookIds: { 'ab-1': true }, kind: 'individual',
    name: { components: [{ kind: 'given', value: 'Astrid' }, { kind: 'surname', value: 'van der Berg' }] },
    emails: { e1: { address: 'astrid@berglabs.example' } },
    phones: { p1: { number: '+31 70 362 4242' } },
    organizations: { o1: { name: 'BergLabs' } },
    addresses: { a1: { street: [{ value: 'Prinsengracht 263' }], locality: 'Amsterdam', country: 'Netherlands', postcode: '1016 GV' } },
    notes: { n1: { note: 'Solutions architect. Keeps the service diagram, ask her before drawing another one.' } },
    media: { photo1: { kind: 'photo' as const, uri: PORTRAIT('women', 58), mediaType: 'image/jpeg' } },
  },
  { id: 'contact-009', uid: 'urn:uuid:c0000009-0000-0000-0000-000000000009', addressBookIds: { 'ab-1': true }, kind: 'individual',
    name: { components: [{ kind: 'given', value: 'Henrik' }, { kind: 'surname', value: 'Nielsen' }] },
    emails: { e1: { address: 'henrik@nielsen-konsult.example' } },
    phones: { p1: { number: '+45 33 42 42 42' } },
    organizations: { o1: { name: 'Nielsen Konsult' } },
    addresses: { a1: { street: [{ value: 'Nyhavn 42' }], locality: 'København', country: 'Denmark', postcode: '1051' } },
    notes: { n1: { note: 'Freelance SRE. On call for our deployment windows, invoices monthly.' } },
    media: { photo1: { kind: 'photo' as const, uri: PORTRAIT('men', 35), mediaType: 'image/jpeg' } },
  },
  { id: 'contact-010', uid: 'urn:uuid:c0000010-0000-0000-0000-000000000010', addressBookIds: { 'ab-1': true }, kind: 'individual',
    name: { components: [{ kind: 'given', value: 'Isabelle' }, { kind: 'surname', value: 'Martin' }] },
    emails: { e1: { address: 'isabelle.martin@sorbonne.example' } },
    phones: { p1: { number: '+33 1 44 27 42 42' } },
    organizations: { o1: { name: 'Sorbonne Université' } },
    addresses: { a1: { street: [{ value: '21 Rue de l\'École de Médecine' }], locality: 'Paris', country: 'France', postcode: '75006' } },
    notes: { n1: { note: 'Professor of computer science. Works on formal verification of mail protocols.' } },
    media: { photo1: { kind: 'photo' as const, uri: PORTRAIT('women', 63), mediaType: 'image/jpeg' } },
  },
  // --- Work address book ---
  { id: 'contact-011', uid: 'urn:uuid:c0000011-0000-0000-0000-000000000011', addressBookIds: { 'ab-2': true }, kind: 'individual',
    name: { components: [{ kind: 'given', value: 'Jacques' }, { kind: 'surname', value: 'Lefèvre' }] },
    emails: { e1: { address: 'jacques@lefevre-avocats.example' } },
    phones: { p1: { number: '+33 1 53 67 42 00' } },
    organizations: { o1: { name: 'Lefèvre & Associés' } },
    addresses: { a1: { street: [{ value: '8 Avenue de l\'Opéra' }], locality: 'Paris', country: 'France', postcode: '75001' } },
    notes: { n1: { note: 'Contract and IP law. Bills in six-minute units, so keep the email short.' } },
    media: { photo1: { kind: 'photo' as const, uri: PORTRAIT('men', 81), mediaType: 'image/jpeg' } },
  },
  { id: 'contact-012', uid: 'urn:uuid:c0000012-0000-0000-0000-000000000012', addressBookIds: { 'ab-2': true }, kind: 'individual',
    name: { components: [{ kind: 'given', value: 'Katrin' }, { kind: 'surname', value: 'Bauer' }] },
    emails: { e1: { address: 'katrin.bauer@charite.example' } },
    phones: { p1: { number: '+49 30 450 570 000' } },
    organizations: { o1: { name: 'Charité Klinik Berlin' } },
    addresses: { a1: { street: [{ value: 'Charitéplatz 1' }], locality: 'Berlin', country: 'Germany', postcode: '10117' } },
    notes: { n1: { note: 'Organises the Berlin team evenings. Books everything three months ahead.' } },
    media: { photo1: { kind: 'photo' as const, uri: PORTRAIT('women', 26), mediaType: 'image/jpeg' } },
  },
  { id: 'contact-013', uid: 'urn:uuid:c0000013-0000-0000-0000-000000000013', addressBookIds: { 'ab-2': true }, kind: 'individual',
    name: { components: [{ kind: 'given', value: 'Liam' }, { kind: 'surname', value: 'Ó Donaill' }] },
    emails: { e1: { address: 'liam.odonaill@finanz.example' } },
    phones: { p1: { number: '+353 1 677 4242' } },
    organizations: { o1: { name: 'Finanz Dublin' } },
    addresses: { a1: { street: [{ value: '42 St. Stephen\'s Green' }], locality: 'Dublin', country: 'Ireland', postcode: 'D02 HX65' } },
    notes: { n1: { note: 'Finance lead in Dublin. Wants the numbers before the meeting, not during it.' } },
    media: { photo1: { kind: 'photo' as const, uri: PORTRAIT('men', 19), mediaType: 'image/jpeg' } },
  },
  { id: 'contact-014', uid: 'urn:uuid:c0000014-0000-0000-0000-000000000014', addressBookIds: { 'ab-2': true }, kind: 'individual',
    name: { components: [{ kind: 'given', value: 'María' }, { kind: 'surname', value: 'García' }] },
    emails: { e1: { address: 'maria@garcia-design.example' } },
    phones: { p1: { number: '+34 91 420 4242' } },
    organizations: { o1: { name: 'García Design Studio' } },
    addresses: { a1: { street: [{ value: 'Calle Gran Vía 42' }], locality: 'Madrid', country: 'Spain', postcode: '28013' } },
    notes: { n1: { note: 'Brand designer. Owns the Figma library, ask before inventing a shade.' } },
    media: { photo1: { kind: 'photo' as const, uri: PORTRAIT('women', 50), mediaType: 'image/jpeg' } },
  },
  { id: 'contact-015', uid: 'urn:uuid:c0000015-0000-0000-0000-000000000015', addressBookIds: { 'ab-2': true }, kind: 'individual',
    name: { components: [{ kind: 'given', value: 'Nils' }, { kind: 'surname', value: 'Andersson' }] },
    emails: { e1: { address: 'nils@digitaal.example' } },
    phones: { p1: { number: '+31 20 624 8815' } },
    organizations: { o1: { name: 'Digitaal BV' } },
    addresses: { a1: { street: [{ value: 'Vijzelstraat 42' }], locality: 'Amsterdam', country: 'Netherlands', postcode: '1017 HK' } },
    notes: { n1: { note: 'Platform engineer. Knows where the old DNS records are buried.' } },
    media: { photo1: { kind: 'photo' as const, uri: PORTRAIT('men', 57), mediaType: 'image/jpeg' } },
  },
  { id: 'contact-016', uid: 'urn:uuid:c0000016-0000-0000-0000-000000000016', addressBookIds: { 'ab-2': true }, kind: 'individual',
    name: { components: [{ kind: 'given', value: 'Olivia' }, { kind: 'surname', value: 'Kowalska' }] },
    emails: { e1: { address: 'olivia@kowalska-marketing.example' } },
    phones: { p1: { number: '+48 22 505 4242' } },
    organizations: { o1: { name: 'Kowalska Marketing' } },
    addresses: { a1: { street: [{ value: 'ul. Nowy Świat 42' }], locality: 'Warszawa', country: 'Poland', postcode: '00-363' } },
    notes: { n1: { note: 'Marketing strategist. Runs the campaign reporting.' } },
    media: { photo1: { kind: 'photo' as const, uri: PORTRAIT('women', 71), mediaType: 'image/jpeg' } },
  },
  { id: 'contact-017', uid: 'urn:uuid:c0000017-0000-0000-0000-000000000017', addressBookIds: { 'ab-2': true }, kind: 'individual',
    name: { components: [{ kind: 'given', value: 'Pádraig' }, { kind: 'surname', value: 'Murphy' }] },
    emails: { e1: { address: 'padraig@murphy-bau.example' } },
    phones: { p1: { number: '+353 86 123 4242' } },
    organizations: { o1: { name: 'Murphy Bau GmbH' } },
    addresses: { a1: { street: [{ value: 'Grafton Street 42' }], locality: 'Dublin', country: 'Ireland', postcode: 'D02 R296' } },
    notes: { n1: { note: 'Runs the Dublin office fit-out. Reachable by phone, not by email.' } },
    media: { photo1: { kind: 'photo' as const, uri: PORTRAIT('men', 93), mediaType: 'image/jpeg' } },
  },
  { id: 'contact-018', uid: 'urn:uuid:c0000018-0000-0000-0000-000000000018', addressBookIds: { 'ab-2': true }, kind: 'individual',
    name: { components: [{ kind: 'given', value: 'Raquel' }, { kind: 'surname', value: 'Ferreira' }] },
    emails: { e1: { address: 'raquel@ferreira-media.example' } },
    phones: { p1: { number: '+351 21 342 4242' } },
    organizations: { o1: { name: 'Ferreira Media' } },
    addresses: { a1: { street: [{ value: 'Rua Augusta 42' }], locality: 'Lisboa', country: 'Portugal', postcode: '1100-053' } },
    notes: { n1: { note: 'Media consultant. Handles press for the Lisbon launch.' } },
    media: { photo1: { kind: 'photo' as const, uri: PORTRAIT('women', 82), mediaType: 'image/jpeg' } },
  },
  { id: 'contact-019', uid: 'urn:uuid:c0000019-0000-0000-0000-000000000019', addressBookIds: { 'ab-2': true }, kind: 'individual',
    name: { components: [{ kind: 'given', value: 'Sébastien' }, { kind: 'surname', value: 'Dumont' }] },
    emails: { e1: { address: 'sebastien@dumont-conseil.example' } },
    phones: { p1: { number: '+32 2 555 4242' } },
    organizations: { o1: { name: 'Dumont Conseil' } },
    addresses: { a1: { street: [{ value: 'Avenue Louise 42' }], locality: 'Bruxelles', country: 'Belgium', postcode: '1050' } },
    notes: { n1: { note: 'Strategy consultant in Brussels. Good on procurement questions.' } },
    media: { photo1: { kind: 'photo' as const, uri: PORTRAIT('men', 4), mediaType: 'image/jpeg' } },
  },
  { id: 'contact-020', uid: 'urn:uuid:c0000020-0000-0000-0000-000000000020', addressBookIds: { 'ab-2': true }, kind: 'individual',
    name: { components: [{ kind: 'given', value: 'Annika' }, { kind: 'surname', value: 'Lindgren' }] },
    emails: { e1: { address: 'annika@lindgren.example' }, e2: { address: 'annika.personal@proton.example' } },
    phones: { p1: { number: '+46 70 123 4242' } },
    organizations: { o1: { name: 'Lindgren Consulting' } },
    addresses: { a1: { street: [{ value: 'Strandvägen 42' }], locality: 'Stockholm', country: 'Sweden', postcode: '114 56' } },
    nicknames: { n1: { name: 'Anni' } },
    notes: { n1: { note: 'Data protection consultant. Reviewed our privacy notice in January.' } },
    media: { photo1: { kind: 'photo' as const, uri: PORTRAIT('women', 36), mediaType: 'image/jpeg' } },
  },
  // --- Groups ---
  { id: 'contact-group-001', addressBookIds: { 'ab-1': true }, kind: 'group' as const,
    uid: 'urn:uuid:g0000001-0000-0000-0000-000000000001',
    name: { components: [{ kind: 'given' as const, value: 'Fjord Systems Team' }], isOrdered: true },
    members: { 'urn:uuid:c0000005-0000-0000-0000-000000000005': true, 'urn:uuid:c0000006-0000-0000-0000-000000000006': true },
  },
  { id: 'contact-group-002', addressBookIds: { 'ab-1': true }, kind: 'group' as const,
    uid: 'urn:uuid:g0000002-0000-0000-0000-000000000002',
    name: { components: [{ kind: 'given' as const, value: 'Design Friends' }], isOrdered: true },
    members: { 'urn:uuid:c0000003-0000-0000-0000-000000000003': true, 'urn:uuid:c0000007-0000-0000-0000-000000000007': true },
  },
  { id: 'contact-group-003', addressBookIds: { 'ab-2': true }, kind: 'group' as const,
    uid: 'urn:uuid:g0000003-0000-0000-0000-000000000003',
    name: { components: [{ kind: 'given' as const, value: 'Legal & Finance' }], isOrdered: true },
    members: { 'urn:uuid:c0000011-0000-0000-0000-000000000011': true, 'urn:uuid:c0000013-0000-0000-0000-000000000013': true },
  },
];

// The sample photos come from randomuser.me: none while third-party traffic
// is off (#903). Set per request in POST, which can await the config.
let samplePhotos = true;

/** Whether contacts carry their sample photos, set per request. */
export function setSamplePhotos(on: boolean): void {
  samplePhotos = on;
}

function handleContactCardGet(args: MethodArgs, callId: string): MethodResult {
  const ids = args.ids as string[] | undefined;
  const found = ids ? contacts.filter((c) => ids.includes(c.id)) : contacts;
  const list = samplePhotos ? found : found.map(({ media: _media, ...rest }) => rest);
  return ['ContactCard/get', { accountId: ACCOUNT_ID, state: nextState(), list, notFound: [] }, callId];
}

function handleAddressBookGet(_args: MethodArgs, callId: string): MethodResult {
  return ['AddressBook/get', { accountId: ACCOUNT_ID, state: nextState(), list: addressBooks, notFound: [] }, callId];
}

function handleAddressBookSet(args: MethodArgs, callId: string): MethodResult {
  const created: Record<string, unknown> = {};
  const updated: Record<string, unknown> = {};
  const destroyed: string[] = [];
  const notDestroyed: Record<string, unknown> = {};

  if (args.create) {
    for (const [tempId, data] of Object.entries(args.create as Record<string, Record<string, unknown>>)) {
      const newId = `ab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const book = { isDefault: false, ...data, id: newId, name: String(data.name ?? 'Untitled') };
      addressBooks.push(book);
      created[tempId] = { id: newId, isDefault: book.isDefault };
    }
  }

  if (args.update) {
    for (const [id, patches] of Object.entries(args.update as Record<string, Record<string, unknown>>)) {
      const idx = addressBooks.findIndex(b => b.id === id);
      if (idx !== -1) {
        addressBooks[idx] = { ...addressBooks[idx], ...patches };
        updated[id] = null;
      }
    }
  }

  if (args.destroy) {
    for (const id of args.destroy as string[]) {
      const idx = addressBooks.findIndex(b => b.id === id);
      if (idx === -1) continue;
      if (addressBooks[idx].isDefault) {
        notDestroyed[id] = { type: 'forbidden', description: 'Cannot destroy the default address book' };
        continue;
      }
      addressBooks.splice(idx, 1);
      // Drop the book from every card, and the card itself once it belongs to none.
      for (let i = contacts.length - 1; i >= 0; i--) {
        const bookIds = contacts[i].addressBookIds as unknown as Record<string, boolean> | undefined;
        if (!bookIds?.[id]) continue;
        const remaining = { ...bookIds };
        delete remaining[id];
        if (Object.keys(remaining).length === 0) contacts.splice(i, 1);
        else contacts[i] = { ...contacts[i], addressBookIds: remaining } as unknown as typeof contacts[number];
      }
      destroyed.push(id);
    }
  }

  return ['AddressBook/set', {
    accountId: ACCOUNT_ID,
    oldState: nextState(),
    newState: nextState(),
    created: Object.keys(created).length > 0 ? created : null,
    updated: Object.keys(updated).length > 0 ? updated : null,
    destroyed: destroyed.length > 0 ? destroyed : null,
    notDestroyed: Object.keys(notDestroyed).length > 0 ? notDestroyed : null,
  }, callId];
}

export const contactMethods: Record<string, MethodHandler> = {
  'ContactCard/get': handleContactCardGet,
  'ContactCard/set': (args, callId) => {
    const created: Record<string, unknown> = {};
    const updated: Record<string, unknown> = {};
    const destroyed: string[] = [];

    if (args.create) {
      for (const [tempId, data] of Object.entries(args.create as Record<string, Record<string, unknown>>)) {
        const newId = `contact-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const newUid = `urn:uuid:${crypto.randomUUID()}`;
        const newContact = { id: newId, uid: newUid, ...data, addressBookIds: data.addressBookIds || { 'ab-1': true } };
        contacts.push(newContact as typeof contacts[number]);
        created[tempId] = { id: newId, uid: newUid };
      }
    }

    if (args.update) {
      for (const [id, patches] of Object.entries(args.update as Record<string, Record<string, unknown>>)) {
        const idx = contacts.findIndex(c => c.id === id);
        if (idx !== -1) {
          contacts[idx] = { ...contacts[idx], ...patches } as typeof contacts[number];
          updated[id] = null;
        }
      }
    }

    if (args.destroy) {
      for (const id of args.destroy as string[]) {
        const idx = contacts.findIndex(c => c.id === id);
        if (idx !== -1) {
          contacts.splice(idx, 1);
          destroyed.push(id);
        }
      }
    }

    return ['ContactCard/set', {
      accountId: ACCOUNT_ID,
      oldState: nextState(),
      newState: nextState(),
      created: Object.keys(created).length > 0 ? created : null,
      updated: Object.keys(updated).length > 0 ? updated : null,
      destroyed: destroyed.length > 0 ? destroyed : null,
    }, callId];
  },
  'ContactCard/query': (args, callId) => {
    const filter = args.filter as Record<string, unknown> | undefined;
    const matches = (c: (typeof contacts)[number], condition: Record<string, unknown>): boolean => {
      const needle = [condition.text, condition.name, condition.email].find((v): v is string => typeof v === 'string');
      if (!needle) return true;
      const card = c as { name?: { components?: Array<{ value?: string }> }; emails?: Record<string, { address?: string }>; organizations?: Record<string, { name?: string }> };
      const names = (card.name?.components ?? []).map((p) => p.value ?? '').join(' ');
      const emails = Object.values(card.emails ?? {}).map((e) => e.address);
      const orgs = Object.values(card.organizations ?? {}).map((o) => o.name);
      return matchesText(needle, [names, ...emails, ...orgs]);
    };
    const list = filter
      ? contacts.filter((c) => matchesFilter(filter, (condition) => matches(c, condition)))
      : contacts;
    return ['ContactCard/query', { accountId: ACCOUNT_ID, queryState: nextState(), ids: list.map(c => c.id), total: list.length, position: 0 }, callId];
  },
  'AddressBook/get': handleAddressBookGet,
  'AddressBook/set': handleAddressBookSet,
};