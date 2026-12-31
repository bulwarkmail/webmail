import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { parseVCard } from "../vcard/parse";
import { generateVCard } from "../vcard/generate";
import { detectDuplicates } from "../vcard/duplicates";
import type { ContactCard } from "@/lib/jmap/types";

beforeEach(() => {
  vi.stubGlobal("crypto", { randomUUID: () => "test-uuid" });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("parseVCard", () => {
  it("parses single vCard with FN (full name)", () => {
    const vcf = `BEGIN:VCARD\r\nVERSION:3.0\r\nFN:John Doe\r\nEMAIL:john@example.com\r\nEND:VCARD`;
    const result = parseVCard(vcf);

    expect(result).toHaveLength(1);
    const card = result[0];
    expect(card.id).toBe("import-test-uuid");
    expect(card.name?.components).toEqual(
      expect.arrayContaining([
        { kind: "given", value: "John" },
        { kind: "surname", value: "Doe" },
      ])
    );
    expect(card.emails?.e0?.address).toBe("john@example.com");
  });

  it("parses vCard with N field (structured name with all components)", () => {
    const vcf = `BEGIN:VCARD\r\nVERSION:3.0\r\nN:Doe;John;Michael;Mr.;Jr.\r\nEMAIL:john@example.com\r\nEND:VCARD`;
    const result = parseVCard(vcf);

    expect(result).toHaveLength(1);
    const components = result[0].name?.components || [];
    expect(components).toEqual([
      { kind: "title", value: "Mr." },
      { kind: "given", value: "John" },
      { kind: "given2", value: "Michael" },
      { kind: "surname", value: "Doe" },
      { kind: "generation", value: "Jr." },
    ]);
  });

  it("preserves FN as name.full so re-export keeps the mandatory FN (#430)", () => {
    // FN alone
    const fnOnly = parseVCard(`BEGIN:VCARD\r\nVERSION:3.0\r\nFN:John Doe\r\nEND:VCARD`);
    expect(fnOnly[0].name?.full).toBe("John Doe");

    // FN before N: N overwrites components but must keep full
    const fnFirst = parseVCard(`BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Dr. John Doe Jr.\r\nN:Doe;John;;;\r\nEND:VCARD`);
    expect(fnFirst[0].name?.full).toBe("Dr. John Doe Jr.");

    // N before FN: FN fills full on the existing name
    const nFirst = parseVCard(`BEGIN:VCARD\r\nVERSION:3.0\r\nN:Doe;John;;;\r\nFN:Dr. John Doe Jr.\r\nEND:VCARD`);
    expect(nFirst[0].name?.full).toBe("Dr. John Doe Jr.");
    expect(nFirst[0].name?.components?.find((c) => c.kind === "given")?.value).toBe("John");
  });

  it("maps prefix and middle name to RFC 9553 standard kinds (issue #224)", () => {
    // N: family;given;additional;prefix;suffix (RFC 6350 order)
    const withPrefix = parseVCard(`BEGIN:VCARD\r\nVERSION:3.0\r\nN:Smith;John;;Mr.;\r\nEMAIL:j@example.com\r\nEND:VCARD`);
    const c1 = withPrefix[0].name?.components || [];
    expect(c1.find((c) => c.kind === "surname")?.value).toBe("Smith");
    expect(c1.find((c) => c.kind === "given")?.value).toBe("John");
    expect(c1.find((c) => c.kind === "title")?.value).toBe("Mr.");

    const withMiddle = parseVCard(`BEGIN:VCARD\r\nVERSION:3.0\r\nN:Smith;John;Mike;;\r\nEMAIL:j@example.com\r\nEND:VCARD`);
    const c2 = withMiddle[0].name?.components || [];
    expect(c2.find((c) => c.kind === "surname")?.value).toBe("Smith");
    expect(c2.find((c) => c.kind === "given")?.value).toBe("John");
    expect(c2.find((c) => c.kind === "given2")?.value).toBe("Mike");
  });

  it("parses vCard with phone, org, and address", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      "FN:Jane Smith",
      "EMAIL;TYPE=WORK:jane@work.com",
      "TEL;TYPE=CELL:+1234567890",
      "ORG:Acme Corp;Engineering",
      "ADR;TYPE=WORK:;;123 Main St;City;State;12345;US",
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    expect(result).toHaveLength(1);
    const card = result[0];

    expect(card.emails?.e0?.address).toBe("jane@work.com");
    expect(card.emails?.e0?.contexts).toEqual({ work: true });

    expect(card.phones?.p0?.number).toBe("+1234567890");

    expect(card.organizations?.o0?.name).toBe("Acme Corp");
    expect(card.organizations?.o0?.units).toEqual([{ name: "Engineering" }]);

    expect(card.addresses?.a0).toMatchObject({
      street: "123 Main St",
      locality: "City",
      region: "State",
      postcode: "12345",
      country: "US",
      contexts: { work: true },
    });
  });

  it("parses vCard with nickname, notes, and UID", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      "FN:Bob Builder",
      "NICKNAME:Bobby",
      "NOTE:Important person",
      "UID:abc-123",
      "EMAIL:bob@example.com",
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    const card = result[0];

    expect(card.nicknames?.n0?.name).toBe("Bobby");
    expect(card.notes?.n0?.note).toBe("Important person");
    expect(card.uid).toBe("abc-123");
  });

  it("parses multi-contact vCard file", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      "FN:Alice",
      "EMAIL:alice@example.com",
      "END:VCARD",
      "BEGIN:VCARD",
      "VERSION:3.0",
      "FN:Bob",
      "EMAIL:bob@example.com",
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    expect(result).toHaveLength(2);
    expect(result[0].emails?.e0?.address).toBe("alice@example.com");
    expect(result[1].emails?.e0?.address).toBe("bob@example.com");
  });

  it("skips malformed vCards without name or email", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      "NOTE:Just a note",
      "END:VCARD",
      "BEGIN:VCARD",
      "VERSION:3.0",
      "FN:Valid Contact",
      "EMAIL:valid@example.com",
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    expect(result).toHaveLength(1);
    expect(result[0].emails?.e0?.address).toBe("valid@example.com");
  });

  it("parses vCard with group kind and members", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      "FN:Team Alpha",
      "KIND:group",
      "MEMBER:urn:uuid:member-1",
      "MEMBER:urn:uuid:member-2",
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    expect(result).toHaveLength(1);
    const card = result[0];

    expect(card.kind).toBe("group");
    expect(card.members).toEqual({ "member-1": true, "member-2": true });
  });

  it("handles folded lines (continuation with leading space)", () => {
    const vcf =
      "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:John\r\n Doe\r\nEMAIL:john@example.com\r\nEND:VCARD";
    const result = parseVCard(vcf);

    expect(result).toHaveLength(1);
    expect(result[0].name?.components).toEqual(
      expect.arrayContaining([{ kind: "given", value: "JohnDoe" }])
    );
  });

  it("handles escaped characters", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      "FN:Test User",
      "NOTE:Line one\\nLine two\\, with comma\\; and semicolon\\\\backslash",
      "EMAIL:test@example.com",
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    expect(result[0].notes?.n0?.note).toBe(
      "Line one\nLine two, with comma; and semicolon\\backslash"
    );
  });

  it("decodes the escaped colons Google Contacts writes (#1438)", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      "FN:Test Example",
      "NOTE:Reference\\: fictional value\\nSecond line\\, with comma\\; and semicolon",
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    expect(result[0].notes?.n0?.note).toBe(
      "Reference: fictional value\nSecond line, with comma; and semicolon"
    );
  });

  it("keeps an escaped backslash literal when an escapable character follows", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      "FN:Paths",
      "NOTE:C:\\\\new\\\\:dir\\\\\\:x\\\\\\\\",
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    expect(result[0].notes?.n0?.note).toBe("C:\\new\\:dir\\:x\\\\");
  });

  it("allows group kind without name or email", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      "KIND:group",
      "MEMBER:urn:uuid:m1",
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    expect(result).toHaveLength(1);
    expect(result[0].kind).toBe("group");
  });

  it("decodes ENCODING=QUOTED-PRINTABLE values with UTF-8 charset", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:2.1",
      "N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:M=C3=BCller;Hans;;;",
      "FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Hans M=C3=BCller",
      "NOTE;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Caf=C3=A9 stra=C3=9Fe",
      "EMAIL:hans@example.com",
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    expect(result).toHaveLength(1);
    const card = result[0];

    const components = card.name?.components || [];
    expect(components.find((c) => c.kind === "given")?.value).toBe("Hans");
    expect(components.find((c) => c.kind === "surname")?.value).toBe("Müller");
    expect(card.notes?.n0?.note).toBe("Café straße");
  });

  it("joins QUOTED-PRINTABLE soft line breaks (= at end of line)", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:2.1",
      "FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Hans=20J=",
      "=C3=BCrgen=20M=C3=BCller",
      "EMAIL:hj@example.com",
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    expect(result).toHaveLength(1);
    const components = result[0].name?.components || [];
    const given = components.find((c) => c.kind === "given")?.value;
    const surname = components.find((c) => c.kind === "surname")?.value;
    expect(given).toBe("Hans");
    expect(surname).toBe("Jürgen Müller");
  });

  it("recognizes bare QUOTED-PRINTABLE encoding parameter (vCard 2.1 style)", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:2.1",
      "FN;QUOTED-PRINTABLE;CHARSET=UTF-8:Caf=C3=A9",
      "EMAIL:c@example.com",
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    const components = result[0].name?.components || [];
    expect(components.find((c) => c.kind === "given")?.value).toBe("Café");
  });

  it("keeps literal non-ASCII characters mixed with =XX escapes in QUOTED-PRINTABLE values", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:2.1",
      "FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Jürgen=20M=C3=BCller",
      "NOTE;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:10€=0AПривет=20🎉",
      "ORG;CHARSET=WINDOWS-1252;ENCODING=QUOTED-PRINTABLE:10€=20Caf=E9",
      "EMAIL:j@example.org",
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    expect(result).toHaveLength(1);
    expect(result[0].name?.full).toBe("Jürgen Müller");
    expect(result[0].notes?.n0?.note).toBe("10€\nПривет 🎉");
    expect(result[0].organizations?.o0?.name).toBe("10€ Café");
  });

  it("parses GENDER, LOGO, SOUND, LABEL, CALURI, CALADRURI, FBURL, SOURCE", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:4.0",
      "FN:Jane Doe",
      "GENDER:F;Female",
      "LOGO;MEDIATYPE=image/png:https://example.com/logo.png",
      "SOUND;MEDIATYPE=audio/ogg:https://example.com/sound.ogg",
      "LABEL;TYPE=HOME:123 Main St\\nSpringfield, IL",
      "ADR;TYPE=HOME:;;123 Main St;Springfield;IL;62704;US",
      "CALURI:https://example.com/calendar/jane",
      "CALADRURI:https://example.com/calendar/jane/schedule",
      "FBURL:https://example.com/freebusy/jane",
      "SOURCE:https://example.com/jane.vcf",
      "EMAIL:jane@example.com",
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    expect(result).toHaveLength(1);
    const card = result[0];

    expect(card.speakToAs).toEqual({ grammaticalGender: "feminine", pronouns: { p0: { pronouns: "Female" } } });
    expect(card.media?.m0).toEqual({
      kind: "logo",
      uri: "https://example.com/logo.png",
      mediaType: "image/png",
    });
    expect(card.media?.m1).toEqual({
      kind: "sound",
      uri: "https://example.com/sound.ogg",
      mediaType: "audio/ogg",
    });
    expect(card.calendarUri).toBe("https://example.com/calendar/jane");
    expect(card.schedulingUri).toBe("https://example.com/calendar/jane/schedule");
    expect(card.freeBusyUri).toBe("https://example.com/freebusy/jane");
    expect(card.source).toBe("https://example.com/jane.vcf");
    // LABEL sets fullAddress on the ADR entry
    expect(card.addresses?.a0?.fullAddress).toBe("123 Main St\nSpringfield, IL");
  });
});

describe("generateVCard", () => {
  it("exports single contact with all fields", () => {
    const contact: ContactCard = {
      id: "c1",
      uid: "uid-1",
      addressBookIds: { ab1: true },
      kind: "individual",
      name: {
        components: [
          { kind: "prefix", value: "Dr." },
          { kind: "given", value: "Jane" },
          { kind: "additional", value: "Marie" },
          { kind: "surname", value: "Smith" },
          { kind: "suffix", value: "PhD" },
        ],
        isOrdered: true,
      },
      emails: {
        e0: { address: "jane@work.com", contexts: { work: true } },
        e1: { address: "jane@home.com", contexts: { private: true } },
      },
      phones: { p0: { number: "+1234567890", contexts: { work: true } } },
      organizations: {
        o0: { name: "Acme Corp", units: [{ name: "Engineering" }] },
      },
      addresses: {
        a0: {
          street: "123 Main St",
          locality: "City",
          region: "State",
          postcode: "12345",
          country: "US",
          contexts: { work: true },
        },
      },
      nicknames: { n0: { name: "JJ" } },
      notes: { n0: { note: "VIP client" } },
    };

    const vcf = generateVCard([contact]);

    expect(vcf).toContain("BEGIN:VCARD");
    expect(vcf).toContain("END:VCARD");
    expect(vcf).toContain("VERSION:4.0");
    expect(vcf).toContain("UID;VALUE=text:uid-1");
    expect(vcf).toContain("KIND:individual");
    expect(vcf).toContain("FN:Dr. Jane Marie Smith PhD");
    expect(vcf).toContain("N:Smith;Jane;Marie;Dr.;PhD");
    expect(vcf).toContain("NICKNAME:JJ");
    expect(vcf).toContain("EMAIL;TYPE=WORK:jane@work.com");
    expect(vcf).toContain("EMAIL;TYPE=HOME:jane@home.com");
    expect(vcf).toContain("TEL;TYPE=WORK:+1234567890");
    expect(vcf).toContain("ORG:Acme Corp;Engineering");
    expect(vcf).toContain("ADR;TYPE=WORK:;;123 Main St;City;State;12345;US");
    expect(vcf).toContain("NOTE:VIP client");
  });

  it("produces valid structure for minimal contact", () => {
    const contact: ContactCard = {
      id: "c2",
      addressBookIds: {},
      name: {
        components: [{ kind: "given", value: "Solo" }],
        isOrdered: true,
      },
    };

    const vcf = generateVCard([contact]);
    const lines = vcf.split("\r\n");

    expect(lines[0]).toBe("BEGIN:VCARD");
    expect(lines[1]).toBe("VERSION:4.0");
    expect(lines).toContain("FN:Solo");
    expect(lines).toContain("N:;Solo;;;");
    // Every line ends with CRLF, END:VCARD included.
    expect(vcf.endsWith("END:VCARD\r\n")).toBe(true);
  });

  it("exports GENDER, LOGO, SOUND, GEO, TZ, CALURI, CALADRURI, FBURL, SOURCE", () => {
    const contact: ContactCard = {
      id: "c-new",
      addressBookIds: {},
      name: {
        components: [{ kind: "given", value: "Jane" }],
        isOrdered: true,
      },
      speakToAs: { grammaticalGender: "feminine", pronouns: { p0: { pronouns: "Female" } } },
      media: {
        m0: { kind: "logo", uri: "https://example.com/logo.png", mediaType: "image/png" },
        m1: { kind: "sound", uri: "https://example.com/sound.ogg", mediaType: "audio/ogg" },
      },
      addresses: {
        a0: {
          street: "123 Main St",
          locality: "City",
          coordinates: "geo:37.386013,-122.082932",
          timeZone: "America/Los_Angeles",
        },
      },
      calendarUri: "https://example.com/calendar/jane",
      schedulingUri: "https://example.com/calendar/jane/schedule",
      freeBusyUri: "https://example.com/freebusy/jane",
      source: "https://example.com/jane.vcf",
    };

    const vcf = generateVCard([contact]);
    expect(vcf).toContain("GENDER:F;Female");
    expect(vcf).toContain("LOGO;VALUE=URI;MEDIATYPE=image/png:https://example.com/logo.png");
    expect(vcf).toContain("SOUND;VALUE=URI;MEDIATYPE=audio/ogg:https://example.com/sound.ogg");
    expect(vcf).toContain("GEO:geo:37.386013,-122.082932");
    expect(vcf).toContain("TZ:America/Los_Angeles");
    expect(vcf).toContain("CALURI:https://example.com/calendar/jane");
    expect(vcf).toContain("CALADRURI:https://example.com/calendar/jane/schedule");
    expect(vcf).toContain("FBURL:https://example.com/freebusy/jane");
    expect(vcf).toContain("SOURCE:https://example.com/jane.vcf");
  });

  it("exports photos whose data: URI names no media type (Stalwart 0.16)", () => {
    const contact: ContactCard = {
      id: "c-photo",
      addressBookIds: {},
      name: { full: "Ann" },
      media: {
        // 0.16.23 (calcard 0.3.14) with the type in mediaType, 0.16.0 (calcard 0.3.2) with none.
        a: { kind: "photo", uri: "data:;base64,/9j/", mediaType: "image/jpeg" },
        b: { kind: "photo", uri: "data:base64,iVBO" },
        c: { kind: "logo", uri: "data:image/png;base64,iVBO", mediaType: "image/png" },
      },
    };

    const lines = generateVCard([contact]).split("\r\n");
    expect(lines).toContain("PHOTO:data:image/jpeg;base64,/9j/");
    expect(lines).toContain("PHOTO:data:;base64,iVBO");
    expect(lines).toContain("LOGO:data:image/png;base64,iVBO");

    const [reparsed] = parseVCard(generateVCard([contact]));
    expect(Object.values(reparsed.media ?? {}).map(m => m.uri)).toEqual([
      "data:image/jpeg;base64,/9j/",
      "data:;base64,iVBO",
      "data:image/png;base64,iVBO",
    ]);
  });

  it("writes nothing for a blob photo that was not downloaded first (Stalwart 1.0)", () => {
    const contact: ContactCard = {
      id: "c-blob",
      addressBookIds: {},
      name: { full: "Ann" },
      media: { photo: { kind: "photo", blobId: "dbcX", mediaType: "image/jpeg" } },
    };
    expect(generateVCard([contact])).not.toContain("PHOTO");
  });

  it("encodes special characters in values", () => {
    const contact: ContactCard = {
      id: "c3",
      addressBookIds: {},
      name: {
        components: [{ kind: "given", value: "Test" }],
        isOrdered: true,
      },
      notes: { n0: { note: "Has comma, semicolon; and newline\nhere" } },
    };

    const vcf = generateVCard([contact]);
    expect(vcf).toContain("NOTE:Has comma\\, semicolon\\; and newline\\nhere");
  });

  it("uses the organization name as FN for organization cards (issue #701)", () => {
    const contact: ContactCard = {
      id: "c4",
      addressBookIds: {},
      kind: "org",
      name: { full: "Acme Corp" },
      organizations: { o0: { name: "Acme Corp" } },
    };

    const vcf = generateVCard([contact]);
    expect(vcf).toContain("KIND:org");
    expect(vcf).toContain("FN:Acme Corp");
    expect(vcf).toContain("ORG:Acme Corp");
  });

  it("falls back to ORG for FN when the card has no name at all", () => {
    const contact: ContactCard = {
      id: "c5",
      addressBookIds: {},
      kind: "org",
      organizations: { o0: { name: "Acme Corp" } },
    };

    expect(generateVCard([contact])).toContain("FN:Acme Corp");
  });
});

describe("vCard 4.0 export (issue #1407)", () => {
  const card = (fields: Partial<ContactCard>): ContactCard => ({
    id: "c1",
    addressBookIds: {},
    name: { full: "Jane Doe", components: [{ kind: "given", value: "Jane" }, { kind: "surname", value: "Doe" }] },
    ...fields,
  });
  const linesOf = (contact: ContactCard) => generateVCard([contact]).split("\r\n");

  it("writes the card from the issue as valid vCard 4.0", () => {
    const vcf = generateVCard([card({
      uid: "sabre-vobject-5e64d0ac-69da-4393-bfe4-87844b9a7db6",
      prodId: "-//MStilkerich//RCMCardDAV v4.4.6//EN",
      updated: "2025-07-28T12:17:00Z",
      emails: { e0: { address: "jane.doe@example.com", pref: 1 } },
      phones: { p0: { number: "+33 6 00 00 00 00", features: { mobile: true, voice: true } } },
      organizations: { o0: { name: "Example" } },
    })]);

    expect(vcf).toBe([
      "BEGIN:VCARD",
      "VERSION:4.0",
      "PRODID:-//Bulwark Mail//Bulwark Webmail//EN",
      "UID;VALUE=text:sabre-vobject-5e64d0ac-69da-4393-bfe4-87844b9a7db6",
      "REV:20250728T121700Z",
      "N:Doe;Jane;;;",
      "FN:Jane Doe",
      "EMAIL;PREF=1:jane.doe@example.com",
      "TEL;TYPE=CELL,VOICE:+33 6 00 00 00 00",
      "ORG:Example",
      "END:VCARD",
      "",
    ].join("\r\n"));
  });

  it("keeps a URI UID without VALUE=text", () => {
    expect(linesOf(card({ uid: "urn:uuid:0f3c9d2e" }))).toContain("UID:urn:uuid:0f3c9d2e");
  });

  it.each([
    [{ mobile: true }, "TEL;TYPE=CELL:+1"],
    [{ cell: true }, "TEL;TYPE=CELL:+1"],
    [{ mobile: true, cell: true }, "TEL;TYPE=CELL:+1"],
    [{ "main-number": true }, "TEL;TYPE=MAIN-NUMBER:+1"],
    [{ "x-sat": true, fax: true }, "TEL;TYPE=X-SAT,FAX:+1"],
    [{ satellite: true }, "TEL:+1"],
  ])("writes phone features %o as %s", (features, expected) => {
    expect(linesOf(card({ phones: { p0: { number: "+1", features } } }))).toContain(expected);
  });

  it.each(["CELL", "cell", "MOBILE"])("imports TEL;TYPE=%s as the RFC 9553 mobile feature", (type) => {
    const [parsed] = parseVCard(`BEGIN:VCARD\r\nVERSION:4.0\r\nFN:Jane\r\nTEL;TYPE=${type}:+1\r\nEND:VCARD\r\n`);
    expect(parsed.phones?.p0?.features).toEqual({ mobile: true });
  });

  it("round-trips a mobile phone", () => {
    const [reparsed] = parseVCard(generateVCard([card({ phones: { p0: { number: "+1", features: { mobile: true } } } })]));
    expect(reparsed.phones?.p0?.features).toEqual({ mobile: true });
  });

  it("writes CREATED in the basic timestamp format", () => {
    expect(linesOf(card({ created: "2024-01-01T08:30:15.250+02:00" }))).toContain("CREATED:20240101T083015+0200");
  });

  it("writes a bare RELATED name as text", () => {
    const lines = linesOf(card({ relatedTo: {
      "Sam Smith, Jr.": { relation: { sibling: true } },
      "urn:uuid:42": { relation: { friend: true } },
    } }));
    expect(lines).toContain("RELATED;VALUE=text;TYPE=sibling:Sam Smith\\, Jr.");
    expect(lines).toContain("RELATED;TYPE=friend:urn:uuid:42");
    const [reparsed] = parseVCard(lines.join("\r\n"));
    expect(Object.keys(reparsed.relatedTo ?? {})).toEqual(["Sam Smith, Jr.", "urn:uuid:42"]);
  });

  it("folds long lines at 75 octets without splitting a UTF-8 character", () => {
    const note = "Rendez-vous à l'hôtel de ville, salle des fêtes, près de l'église ".repeat(4).trim();
    const vcf = generateVCard([card({ notes: { n0: { note } } })]);
    const encoder = new TextEncoder();
    for (const line of vcf.split("\r\n")) {
      expect(encoder.encode(line).length).toBeLessThanOrEqual(75);
    }
    expect(vcf).toContain("\r\n ");
    expect(parseVCard(vcf)[0].notes?.n0?.note).toBe(note);
  });

  it("folds an inline photo and reads it back", () => {
    const data = "iVBORw0KGgo".repeat(40);
    const vcf = generateVCard([card({ media: { m0: { kind: "photo", uri: `data:image/png;base64,${data}` } } })]);
    expect(vcf.split("\r\n").every(line => line.length <= 75)).toBe(true);
    expect(parseVCard(vcf)[0].media?.m0?.uri).toBe(`data:image/png;base64,${data}`);
  });

  it("ends every card with CRLF so cards concatenate cleanly", () => {
    const vcf = generateVCard([card({ uid: "urn:uuid:a" }), card({ uid: "urn:uuid:b" })]);
    expect(vcf).toContain("END:VCARD\r\nBEGIN:VCARD\r\n");
    expect(vcf.endsWith("END:VCARD\r\n")).toBe(true);
    expect(parseVCard(vcf).map(c => c.uid)).toEqual(["urn:uuid:a", "urn:uuid:b"]);
  });
});

describe("organization-only cards (issue #701)", () => {
  it("keeps a vCard that has only an organization name", () => {
    const parsed = parseVCard([
      "BEGIN:VCARD",
      "VERSION:4.0",
      "KIND:org",
      "ORG:Acme Corp",
      "END:VCARD",
    ].join("\r\n"));

    expect(parsed).toHaveLength(1);
    expect(parsed[0].kind).toBe("org");
    expect(parsed[0].organizations?.o0.name).toBe("Acme Corp");
  });
});

describe("MEMBER export", () => {
  const group = (members: Record<string, boolean>): ContactCard => ({
    id: "g1",
    addressBookIds: {},
    kind: "group",
    name: { full: "Team" },
    members,
  });

  it("writes a member key that is already a URI as it is", () => {
    // Groups made in Bulwark key members by uid (urn:uuid:); CardDAV groups
    // keep whatever MEMBER value the client sent.
    const vcf = generateVCard([group({ "urn:uuid:0f3c9d2e": true, "mailto:ann@example.com": true })]);
    const lines = vcf.split("\r\n");
    expect(lines).toContain("MEMBER:urn:uuid:0f3c9d2e");
    expect(lines).toContain("MEMBER:mailto:ann@example.com");
    expect(vcf).not.toContain("urn:uuid:urn:uuid:");
  });

  it("round-trips members through import and export", () => {
    const [parsed] = parseVCard([
      "BEGIN:VCARD",
      "VERSION:3.0",
      "FN:Team",
      "KIND:group",
      "MEMBER:urn:uuid:member-1",
      "MEMBER:mailto:ann@example.com",
      "END:VCARD",
    ].join("\r\n"));
    const [reparsed] = parseVCard(generateVCard([parsed]));
    expect(reparsed.members).toEqual(parsed.members);
    expect(generateVCard([parsed])).toContain("MEMBER:urn:uuid:member-1");
  });
});

describe("round-trip: parse → generate → parse", () => {
  it("produces structurally equivalent data", () => {
    const original = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      "FN:John Doe",
      "N:Doe;John;;;",
      "EMAIL;TYPE=WORK:john@work.com",
      "TEL:+1234567890",
      "ORG:Acme Corp",
      "NICKNAME:JD",
      "NOTE:A note",
      "UID:round-trip-1",
      "END:VCARD",
    ].join("\r\n");

    const parsed = parseVCard(original);
    const exported = generateVCard(parsed);
    const reparsed = parseVCard(exported);

    expect(reparsed).toHaveLength(1);
    const a = parsed[0];
    const b = reparsed[0];

    expect(b.name?.components).toEqual(a.name?.components);
    expect(b.emails?.e0?.address).toBe(a.emails?.e0?.address);
    expect(b.phones?.p0?.number).toBe(a.phones?.p0?.number);
    expect(b.organizations?.o0?.name).toBe(a.organizations?.o0?.name);
    expect(b.nicknames?.n0?.name).toBe(a.nicknames?.n0?.name);
    expect(b.notes?.n0?.note).toBe(a.notes?.n0?.note);
    expect(b.uid).toBe(a.uid);
  });
});

describe("a TYPE written several times", () => {
  it("keeps every type, as Apple exports them", () => {
    const [card] = parseVCard([
      "BEGIN:VCARD", "VERSION:3.0", "FN:Test Person",
      "TEL;type=CELL;type=VOICE;type=pref:+1",
      "URL;type=WORK;type=pref:https://example.com",
      "X-SOCIALPROFILE;type=twitter;type=pref:https://example.com/x",
      "END:VCARD",
    ].join("\r\n"));
    expect(card.phones?.p0).toMatchObject({ features: { mobile: true, voice: true }, pref: 1 });
    expect(card.onlineServices?.u0).toMatchObject({ contexts: { work: true }, pref: 1 });
    expect(card.onlineServices?.u0.label).toBeUndefined();
    expect(card.onlineServices?.u1).toMatchObject({ service: "twitter", pref: 1 });
  });
});

describe("escaped separators inside a value", () => {
  it("keeps names, company, address, categories and pronouns as they were after export and import", () => {
    const card: ContactCard = {
      id: "c1",
      addressBookIds: {},
      name: { components: [{ kind: "given", value: "A;B" }, { kind: "surname", value: "C\\" }], isOrdered: true },
      organizations: { o0: { name: "Example; Inc", units: [{ name: "R;D" }] } },
      addresses: { a0: { street: "Main St 1; Floor 2", locality: "Town, North" } },
      keywords: { "a,b": true, c: true },
      speakToAs: { pronouns: { p0: { pronouns: "they; them" } } },
    };
    const [read] = parseVCard(generateVCard([card]));
    expect(read.name?.components).toEqual(card.name?.components);
    expect(read.organizations?.o0).toEqual(card.organizations?.o0);
    expect(read.addresses?.a0).toMatchObject({ street: "Main St 1; Floor 2", locality: "Town, North" });
    expect(read.keywords).toEqual({ "a,b": true, c: true });
    expect(read.speakToAs?.pronouns?.p0?.pronouns).toBe("they; them");
  });
});

describe("vCard 4.0 parsing (issue #289)", () => {
  it("strips group prefix from property names (item1.EMAIL)", () => {
    // Evolution / Apple Contacts emit grouped properties so an X-ABLABEL line
    // can attach a label. We must still parse the EMAIL itself.
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:4.0",
      "FN:Ada Lovelace",
      "item1.EMAIL:ada@example.com",
      "item1.X-ABLABEL:Personal",
      "item2.TEL:tel:+1-555-0100",
      "item2.X-ABLABEL:Mobile",
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    expect(result).toHaveLength(1);
    const card = result[0];
    expect(card.emails?.e0?.address).toBe("ada@example.com");
    expect(card.phones?.p0?.number).toBe("+1-555-0100");
  });

  it("strips tel:/mailto: URI scheme from TEL/EMAIL values", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:4.0",
      "FN:Alan Turing",
      "EMAIL:mailto:alan@example.com",
      "TEL;VALUE=uri:tel:+44-20-1234-5678",
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    expect(result[0].emails?.e0?.address).toBe("alan@example.com");
    expect(result[0].phones?.p0?.number).toBe("+44-20-1234-5678");
  });

  it("maps PREF=n parameter to pref field", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:4.0",
      "FN:Grace Hopper",
      "EMAIL;PREF=1:grace@home.example",
      "EMAIL;PREF=2:grace@work.example",
      "TEL;PREF=1:+1-555-9999",
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    expect(result[0].emails?.e0?.pref).toBe(1);
    expect(result[0].emails?.e1?.pref).toBe(2);
    expect(result[0].phones?.p0?.pref).toBe(1);
  });

  it("decodes RFC 6868 caret-encoded parameter values", () => {
    // ^n → LF, ^^ → ^, ^' → DQUOTE
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:4.0",
      "FN:Test",
      'ADR;LABEL="Line 1^nLine 2";TYPE=HOME:;;Sub St;Town;;;US',
      "EMAIL:t@example.com",
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    expect(result[0].addresses?.a0?.fullAddress).toBe("Line 1\nLine 2");
    expect(result[0].addresses?.a0?.contexts).toEqual({ private: true });
  });

  it("survives quoted parameter values containing semicolons", () => {
    // Without quote-aware param splitting, the ; inside LABEL would shred
    // the param list and the ADR would lose its TYPE.
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:4.0",
      "FN:Lev",
      'ADR;LABEL="Building A; Suite 12";TYPE=WORK:;;1 Plaza;NYC;NY;10001;US',
      "EMAIL:lev@example.com",
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    expect(result[0].addresses?.a0?.fullAddress).toBe("Building A; Suite 12");
    expect(result[0].addresses?.a0?.contexts).toEqual({ work: true });
    expect(result[0].addresses?.a0?.locality).toBe("NYC");
  });

  it("parses BIRTHPLACE and DEATHPLACE (RFC 6474)", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:4.0",
      "FN:Marie Curie",
      "BDAY:18671107",
      "BIRTHPLACE:Warsaw\\, Poland",
      "DEATHDATE:19340704",
      "DEATHPLACE:Passy\\, France",
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    const annivs = Object.values(result[0].anniversaries || {});
    const birth = annivs.find((a) => a.kind === "birth");
    const death = annivs.find((a) => a.kind === "death");
    expect(birth?.place?.fullAddress).toBe("Warsaw, Poland");
    expect(death?.place?.fullAddress).toBe("Passy, France");
  });

  it("parses EXPERTISE / HOBBY / INTEREST with LEVEL (RFC 6715)", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:4.0",
      "FN:Polymath",
      "EXPERTISE;LEVEL=expert:cryptography",
      "EXPERTISE;LEVEL=beginner:welding",
      "HOBBY;LEVEL=high:gardening",
      "INTEREST;LEVEL=medium:opera",
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    const info = Object.values(result[0].personalInfo || {});
    expect(info).toEqual(expect.arrayContaining([
      { kind: "expertise", value: "cryptography", level: "high" },
      { kind: "expertise", value: "welding", level: "low" },
      { kind: "hobby", value: "gardening", level: "high" },
      { kind: "interest", value: "opera", level: "medium" },
    ]));
  });

  it("parses ORG-DIRECTORY (RFC 6715) and CONTACT-URI (RFC 8605)", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:4.0",
      "FN:Corp Person",
      "ORG-DIRECTORY:https://example.com/staff/",
      "CONTACT-URI;PREF=1:https://example.com/contact",
      "EMAIL:c@example.com",
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    expect(Object.values(result[0].directories || {})[0]).toMatchObject({
      uri: "https://example.com/staff/",
      kind: "directory",
    });
    const links = Object.values(result[0].links || {});
    expect(links[0]).toMatchObject({
      uri: "https://example.com/contact",
      kind: "contact",
      pref: 1,
    });
  });

  it("parses RFC 9554 CREATED, GRAMGENDER, PRONOUNS", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:4.0",
      "FN:Modern Person",
      "CREATED:20250101T120000Z",
      "GRAMGENDER:neuter",
      "PRONOUNS:they/them",
      "PRONOUNS;PREF=2:ze/zir",
      "EMAIL:m@example.com",
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    expect(result[0].created).toBe("20250101T120000Z");
    expect(result[0].speakToAs?.grammaticalGender).toBe("neuter");
    const pronouns = Object.values(result[0].speakToAs?.pronouns || {});
    expect(pronouns).toEqual(expect.arrayContaining([
      expect.objectContaining({ pronouns: "they/them" }),
      expect.objectContaining({ pronouns: "ze/zir", pref: 2 }),
    ]));
  });

  it("accepts vCard 4.0 KIND values (location, device, application)", () => {
    for (const k of ["location", "device", "application"] as const) {
      const vcf = [
        "BEGIN:VCARD",
        "VERSION:4.0",
        `KIND:${k}`,
        "FN:Thing",
        "END:VCARD",
      ].join("\r\n");
      expect(parseVCard(vcf)[0].kind).toBe(k);
    }
  });

  it("handles ADR with LABEL/GEO/TZ/CC parameters (RFC 9554)", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:4.0",
      "FN:GeoPerson",
      'ADR;CC=DE;GEO="geo:52.5,13.4";TZ=Europe/Berlin;LABEL="Unter den Linden 1\\nBerlin":;;Unter den Linden 1;Berlin;;10117;Germany',
      "END:VCARD",
    ].join("\r\n");

    const result = parseVCard(vcf);
    const addr = result[0].addresses?.a0;
    expect(addr?.countryCode).toBe("DE");
    expect(addr?.coordinates).toBe("52.5,13.4");
    expect(addr?.timeZone).toBe("Europe/Berlin");
    expect(addr?.fullAddress).toContain("Unter den Linden 1");
    expect(addr?.locality).toBe("Berlin");
  });

  it("unfolds LF-only continuation lines (no CR)", () => {
    // Unix exporters often use LF only; we must still unfold.
    const vcf = "BEGIN:VCARD\nVERSION:4.0\nFN:John\n Doe\nEMAIL:j@d.com\nEND:VCARD";
    const result = parseVCard(vcf);
    expect(result[0].name?.components).toEqual(
      expect.arrayContaining([{ kind: "given", value: "JohnDoe" }])
    );
  });

  it("round-trips vCard 4.0-only properties through generateVCard", () => {
    const original = [
      "BEGIN:VCARD",
      "VERSION:4.0",
      "FN:Round Trip",
      "EMAIL;PREF=1:rt@example.com",
      "BDAY:19700101",
      "BIRTHPLACE:Somewhere",
      "EXPERTISE;LEVEL=expert:vCard",
      "HOBBY;LEVEL=medium:reading",
      "ORG-DIRECTORY:https://example.com/dir",
      "CONTACT-URI:https://example.com/contact",
      "CREATED:20240101T000000Z",
      "END:VCARD",
    ].join("\r\n");

    const exported = generateVCard(parseVCard(original));
    const reparsed = parseVCard(exported)[0];

    expect(reparsed.emails?.e0?.pref).toBe(1);
    expect(Object.values(reparsed.anniversaries || {}).find(a => a.kind === "birth")?.place?.fullAddress).toBe("Somewhere");
    const info = Object.values(reparsed.personalInfo || {});
    expect(info).toEqual(expect.arrayContaining([
      { kind: "expertise", value: "vCard", level: "high" },
      { kind: "hobby", value: "reading", level: "medium" },
    ]));
    expect(Object.values(reparsed.directories || {})[0]?.uri).toBe("https://example.com/dir");
    expect(Object.values(reparsed.links || {})[0]).toMatchObject({
      uri: "https://example.com/contact",
      kind: "contact",
    });
    expect(reparsed.created).toBe("20240101T000000Z");
  });
});

describe("anniversary dates (issue #224)", () => {
  const parseOne = (...props: string[]) =>
    parseVCard(["BEGIN:VCARD", "VERSION:4.0", "FN:Test Person", ...props, "END:VCARD"].join("\r\n"))[0];

  it("parses BDAY into a structured PartialDate, not a raw string", () => {
    // JSContact rejects a string date, which is why imported birthdays used
    // to disappear once they reached the server.
    const card = parseOne("BDAY:19850412");
    const birth = Object.values(card.anniversaries || {}).find(a => a.kind === "birth");
    expect(birth?.date).toEqual({ year: 1985, month: 4, day: 12 });
  });

  it.each([
    ["BDAY:1985-04-12", { year: 1985, month: 4, day: 12 }],
    ["BDAY:19850412T232050Z", { year: 1985, month: 4, day: 12 }],
    ["BDAY:1985-04-12T00:00:00Z", { year: 1985, month: 4, day: 12 }],
    ["BDAY:--0412", { month: 4, day: 12 }],
    ["BDAY:--04-12", { month: 4, day: 12 }],
    ["BDAY:--04", { month: 4 }],
    ["BDAY:---12", { day: 12 }],
    ["BDAY:1985-04", { year: 1985, month: 4 }],
    ["BDAY:1985", { year: 1985 }],
  ])("parses %s", (prop, expected) => {
    const card = parseOne(prop);
    expect(Object.values(card.anniversaries || {})[0]?.date).toEqual(expected);
  });

  it.each([
    "BDAY;VALUE=text:circa 1800",
    "BDAY:not-a-date",
    "BDAY:1985-13-01",
    "BDAY:",
  ])("drops the unrepresentable date in %s", (prop) => {
    expect(parseOne(prop).anniversaries).toBeUndefined();
  });

  it("keeps BDAY and ANNIVERSARY side by side instead of overwriting", () => {
    const card = parseOne("ANNIVERSARY:20100601", "BDAY:19850412");
    const kinds = Object.values(card.anniversaries || {}).map(a => a.kind);
    expect(kinds).toEqual(expect.arrayContaining(["wedding", "birth"]));
    expect(Object.keys(card.anniversaries || {})).toHaveLength(2);
  });

  it("keeps a birthplace without a birthday in the notes", () => {
    const card = parseOne("ANNIVERSARY:20100601", "BIRTHPLACE:Berlin");
    expect(Object.values(card.anniversaries || {})).toEqual([
      { kind: "wedding", date: { year: 2010, month: 6, day: 1 } },
    ]);
    expect(Object.values(card.notes || {})).toEqual([{ note: "Birthplace: Berlin" }]);
  });

  it("round-trips a birthday through generateVCard", () => {
    const exported = generateVCard([parseOne("BDAY:19850412")]);
    expect(exported).toContain("BDAY:19850412");
    const reparsed = parseVCard(exported)[0];
    expect(Object.values(reparsed.anniversaries || {})[0]?.date).toEqual({
      year: 1985, month: 4, day: 12,
    });
  });

  it.each([
    ["BDAY:--0412", { month: 4, day: 12 }],
    ["BDAY:--04", { month: 4 }],
    ["BDAY:---12", { day: 12 }],
  ])("round-trips a birthday without a year (%s)", (line, date) => {
    const exported = generateVCard([parseOne(line)]);
    expect(exported).toContain(`${line}\r\n`);
    expect(Object.values(parseVCard(exported)[0].anniversaries || {})[0]?.date).toEqual(date);
  });

  it("leaves out a date with nothing in it", () => {
    const card = parseOne("NOTE:x");
    card.anniversaries = { a0: { kind: "birth", date: {} } };
    expect(generateVCard([card])).not.toContain("BDAY");
  });
});

describe("vendor extensions (issue #224)", () => {
  const parseOne = (...props: string[]) =>
    parseVCard(["BEGIN:VCARD", "VERSION:3.0", "FN:Test Person", ...props, "END:VCARD"].join("\r\n"))[0];

  it("imports X-ANDROID-CUSTOM nicknames", () => {
    const card = parseOne("X-ANDROID-CUSTOM:vnd.android.cursor.item/nickname;Bobby;1;;;;;;;;;;;;;");
    expect(Object.values(card.nicknames || {})).toEqual([{ name: "Bobby" }]);
  });

  it("imports X-ANDROID-CUSTOM contact events as anniversaries", () => {
    const card = parseOne(
      "X-ANDROID-CUSTOM:vnd.android.cursor.item/contact_event;1985-04-12;3;;;;;;;;;;;;;",
      "X-ANDROID-CUSTOM:vnd.android.cursor.item/contact_event;2010-06-01;1;;;;;;;;;;;;;",
    );
    expect(Object.values(card.anniversaries || {})).toEqual([
      { kind: "birth", date: { year: 1985, month: 4, day: 12 } },
      { kind: "wedding", date: { year: 2010, month: 6, day: 1 } },
    ]);
  });

  it("imports X-ANDROID-CUSTOM relations", () => {
    const card = parseOne("X-ANDROID-CUSTOM:vnd.android.cursor.item/relation;Jane Doe;14;;;;;;;;;;;;;");
    expect(card.relatedTo?.["Jane Doe"]).toEqual({ relation: { spouse: true } });
  });

  it("imports Apple grouped X-ABDATE with its X-ABLABEL", () => {
    const card = parseOne(
      "item1.X-ABDATE:2010-06-01",
      "item1.X-ABLABEL:_$!<Anniversary>!$_",
      "item2.X-ABDATE:2015-09-20",
      "item2.X-ABLABEL:First day at work",
    );
    expect(Object.values(card.anniversaries || {})).toEqual([
      { kind: "wedding", date: { year: 2010, month: 6, day: 1 } },
      { kind: "other", date: { year: 2015, month: 9, day: 20 } },
    ]);
  });

  it("applies a grouped X-ABLABEL to the property it labels", () => {
    const card = parseOne(
      "item1.TEL;TYPE=VOICE:+1-555-0100",
      "item1.X-ABLABEL:Ski cabin",
      "item2.EMAIL:side@example.com",
      "item2.X-ABLABEL:_$!<Other>!$_",
    );
    expect(card.phones?.p0?.label).toBe("Ski cabin");
    expect(card.emails?.e0?.label).toBe("Other");
  });

  it("imports X-ABRELATEDNAMES and X-SPOUSE as relations", () => {
    const card = parseOne(
      "item1.X-ABRELATEDNAMES:Sam Smith",
      "item1.X-ABLABEL:_$!<Brother>!$_",
      "X-SPOUSE:Alex Smith",
    );
    expect(card.relatedTo?.["Sam Smith"]).toEqual({ relation: { sibling: true } });
    expect(card.relatedTo?.["Alex Smith"]).toEqual({ relation: { spouse: true } });
  });

  it("imports X- instant-messaging handles as online services", () => {
    const card = parseOne("X-SKYPE-USERNAME:jdoe", "X-TWITTER:https://twitter.com/jdoe");
    const services = Object.values(card.onlineServices || {});
    expect(services).toEqual(expect.arrayContaining([
      expect.objectContaining({ service: "Skype", uri: "jdoe", user: "jdoe" }),
      expect.objectContaining({ service: "Twitter", uri: "https://twitter.com/jdoe" }),
    ]));
    expect(services.find(s => s.service === "Twitter")?.user).toBeUndefined();
  });

  it("imports X-GENDER and round-trips X-MAIDENNAME", () => {
    const card = parseOne("N:Smith;Jane;;;", "X-GENDER:Female", "X-MAIDENNAME:Brown");
    expect(card.speakToAs?.grammaticalGender).toBe("feminine");
    expect(card.name?.components).toEqual(
      expect.arrayContaining([{ kind: "surname2", value: "Brown" }])
    );

    const reparsed = parseVCard(generateVCard([card]))[0];
    expect(reparsed.name?.components).toEqual(
      expect.arrayContaining([{ kind: "surname2", value: "Brown" }])
    );
  });

  it("leaves unknown X- properties alone", () => {
    const card = parseOne("X-SOMETHING-ELSE:whatever");
    expect(card.onlineServices).toBeUndefined();
    expect(card.notes).toBeUndefined();
  });
});

describe("detectDuplicates", () => {
  it("keeps groups with distinct UIDs even when they share a name", () => {
    const group = (uid: string): ContactCard => ({ id: uid, uid, kind: "group", addressBookIds: {}, name: { full: "Team" } });
    const first = group("one");
    const second = group("two");
    expect([...detectDuplicates([], [first, second, group("urn:uuid:two")])]).toEqual([[2, "two"]]);
    expect(detectDuplicates([first], [second]).size).toBe(0);
  });

  it("detects duplicates by matching email (case-insensitive)", () => {
    const existing: ContactCard[] = [
      {
        id: "existing-1",
        addressBookIds: {},
        emails: { e0: { address: "Alice@Example.com" } },
      },
    ];
    const incoming: ContactCard[] = [
      {
        id: "new-1",
        addressBookIds: {},
        emails: { e0: { address: "alice@example.com" } },
      },
    ];

    const dupes = detectDuplicates(existing, incoming);
    expect(dupes.size).toBe(1);
    expect(dupes.get(0)).toBe("existing-1");
  });

  // pim-p2-15 (2026-11-04): a CSV with the same address on two rows imported both.
  it("marks a later card of the same file with the same address as a duplicate of the first", () => {
    const incoming: ContactCard[] = [
      { id: "row-1", addressBookIds: {}, emails: { e0: { address: "anna@example.org" } } },
      { id: "row-2", addressBookIds: {}, emails: { e0: { address: "bob@example.org" } } },
      { id: "row-3", addressBookIds: {}, emails: { e0: { address: " Anna@Example.org" } } },
    ];
    const dupes = detectDuplicates([], incoming);
    expect([...dupes.entries()]).toEqual([[2, "row-1"]]);
  });

  it("returns empty map when no duplicates", () => {
    const existing: ContactCard[] = [
      {
        id: "existing-1",
        addressBookIds: {},
        emails: { e0: { address: "alice@example.com" } },
      },
    ];
    const incoming: ContactCard[] = [
      {
        id: "new-1",
        addressBookIds: {},
        emails: { e0: { address: "bob@example.com" } },
      },
    ];

    const dupes = detectDuplicates(existing, incoming);
    expect(dupes.size).toBe(0);
  });

  it("handles contacts without emails", () => {
    const existing: ContactCard[] = [
      { id: "existing-1", addressBookIds: {} },
    ];
    const incoming: ContactCard[] = [
      { id: "new-1", addressBookIds: {} },
      {
        id: "new-2",
        addressBookIds: {},
        emails: { e0: { address: "a@b.com" } },
      },
    ];

    const dupes = detectDuplicates(existing, incoming);
    expect(dupes.size).toBe(0);
  });

  // Importing a file again adds only what isn't there yet (#2566).
  describe("cards without an e-mail address", () => {
    const file = [
      ["FN:Harbor Office", "N:Office;Harbor;;;", "TEL:+49 30 5550 101"],
      ["FN:Mia Lindgren", "N:Lindgren;Mia;;;"],
      ["FN:Tide Works", "ORG:Tide Works", "ADR:;;Quay 4;Kiel;;24103;"],
    ].map((lines) => ["BEGIN:VCARD", "VERSION:3.0", ...lines, "END:VCARD"].join("\r\n")).join("\r\n");
    const stored = () => parseVCard(file).map((card, i) => ({ ...card, id: `stored-${i}` }));

    it("finds each of them again in the contacts the same file made", () => {
      expect([...detectDuplicates(stored(), parseVCard(file)).entries()]).toEqual([[0, "stored-0"], [1, "stored-1"], [2, "stored-2"]]);
    });

    it("finds one whose name the server keeps in one piece", () => {
      const existing = stored().map((card) => ({ ...card, name: { full: card.name?.full ?? "" } }));
      expect(detectDuplicates(existing as ContactCard[], parseVCard(file)).get(1)).toBe("stored-1");
    });

    const person = (...lines: string[]) => parseVCard(["BEGIN:VCARD", "VERSION:3.0", "FN:Peter Berg", ...lines, "END:VCARD"].join("\r\n"))[0];
    const number = "TEL:+49 30 5550 303";
    it.each([
      ["father and son on one number", [number, "BDAY:1951-03-02"], [number, "BDAY:1984-07-19"]],
      ["one address for two people", ["EMAIL:berg@example.org", "BDAY:1951-03-02"], ["EMAIL:berg@example.org", "BDAY:1984-07-19"]],
      ["birthdays", ["BDAY:1951-03-02"], ["BDAY:1984-07-19"]],
      ["one birthday that is known", ["BDAY:1951-03-02"], []],
      ["notes", ["NOTE:Harbour master"], ["NOTE:Plays the cello"]],
      ["websites", ["URL:https://one.example"], ["URL:https://two.example"]],
      ["titles", ["TITLE:Dentist"], ["TITLE:Carpenter"]],
    ])("keeps two people of one name apart: %s", (_what, one, other) => {
      expect(detectDuplicates([person(...one)], [person(...other)]).size).toBe(0);
      expect(detectDuplicates([], [person(...one), person(...other)]).size).toBe(0);
      expect(detectDuplicates([person(...one)], [person(...one)]).size).toBe(1);
    });

    it.each([["a number", [number]], ["an address", ["EMAIL:berg@example.org"]], ["neither", []]])("takes a birthday without its year for the same one: with %s", (_what, more) => {
      const [full, dayOnly] = [person(...more, "BDAY:1951-03-02"), person(...more, "BDAY:--0302")];
      expect(detectDuplicates([full], [dayOnly]).size).toBe(1);
      expect(detectDuplicates([dayOnly], [full]).size).toBe(1);
      expect(detectDuplicates([full], [person(...more, "BDAY:--0303")]).size).toBe(0);
    });

    it("takes a birthday without its year for one of two people, not for both", () => {
      const born = (date: string, id: string) => ({ ...person(number, `BDAY:${date}`), id });
      const [father, son, someone] = [born("1951-03-02", "father"), born("1984-03-02", "son"), born("--0302", "someone")];
      expect([...detectDuplicates([someone], [father, son])]).toEqual([[0, "someone"]]);
      expect([...detectDuplicates([], [someone, father, son])]).toEqual([[1, "someone"]]);
      // The one with the year first, whichever is listed last.
      expect([...detectDuplicates([son, someone], [son, father])]).toEqual([[0, "son"], [1, "someone"]]);
      expect([...detectDuplicates([someone, son], [father, son])]).toEqual([[0, "someone"], [1, "son"]]);
    });

    it("finds the right one of two people with one number", () => {
      const both = [{ ...person(number, "BDAY:1951-03-02"), id: "father" }, { ...person(number, "BDAY:1984-07-19"), id: "son" }];
      expect(detectDuplicates(both, [person(number, "BDAY:1951-03-02")]).get(0)).toBe("father");
    });

    it("keeps two people of the same name with different numbers apart", () => {
      const other = parseVCard("BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Harbor Office\r\nTEL:+49 30 5550 202\r\nEND:VCARD");
      expect(detectDuplicates(stored(), other).size).toBe(0);
    });
  });

  it("finds a card by its UID after its address was changed", () => {
    const born = (year: number) => ({ b: { kind: "birth" as const, date: { year, month: 3, day: 2 } } });
    const existing = { id: "existing-1", uid: "urn:uuid:a1", addressBookIds: {}, emails: { e0: { address: "new@example.org" } }, anniversaries: born(1951) };
    const incoming = { id: "row-1", uid: "a1", addressBookIds: {}, emails: { e0: { address: "old@example.org" } }, anniversaries: born(1915) };
    expect(detectDuplicates([existing as ContactCard], [incoming as ContactCard]).get(0)).toBe("existing-1");
  });
});

function cardWith(...lines: string[]) {
  const [parsed] = parseVCard(['BEGIN:VCARD', 'VERSION:3.0', 'FN:Anna Berg', ...lines, 'END:VCARD'].join('\r\n'));
  return parsed;
}

describe('vCard import of less common properties', () => {
  it('reads vendor IM properties as online services, a bare handle as the user', () => {
    expect(Object.values(cardWith('X-SKYPE:anna.berg', 'X-MATRIX:matrix:u/anna:example.org').onlineServices ?? {})).toEqual([
      { uri: 'anna.berg', service: 'Skype', pref: undefined, contexts: undefined, user: 'anna.berg' },
      { uri: 'matrix:u/anna:example.org', service: 'Matrix', pref: undefined, contexts: undefined },
    ]);
  });

  it('reads a social profile, naming the service by its TYPE', () => {
    expect(Object.values(cardWith('X-SOCIALPROFILE;TYPE=mastodon:https://social.example/@anna').onlineServices ?? {})).toEqual([
      { uri: 'https://social.example/@anna', contexts: undefined, pref: undefined, service: 'mastodon' },
    ]);
    expect(Object.values(cardWith('SOCIALPROFILE;TYPE=work:https://example.org/anna').onlineServices ?? {})[0].service).toBeUndefined();
  });

  it('joins the lines of a quoted-printable note in the short form', () => {
    expect(Object.values(cardWith('NOTE;QUOTED-PRINTABLE:first=0D=0A=', 'second half =', 'and the end').notes ?? {}))
      .toEqual([{ note: 'first\r\nsecond half and the end' }]);
  });

  it('keeps an inline PGP key with its type through an export', () => {
    for (const line of ['KEY;ENCODING=b;TYPE=PGP:mQENBF+/AAA=', 'KEY;PGP;ENCODING=BASE64:mQENBF+/AAA=']) {
      const parsed = cardWith(line);
      const key = { uri: 'data:application/pgp-keys;base64,mQENBF+/AAA=', mediaType: 'application/pgp-keys', contexts: undefined };
      expect(parsed.cryptoKeys).toEqual({ k0: key });
      expect(parseVCard(generateVCard([parsed]))[0].cryptoKeys).toEqual({ k0: key });
    }
  });

  it('reads keys with their media type and categories as keywords', () => {
    const parsed = cardWith('KEY;MEDIATYPE=application/pgp-keys:https://example.org/anna.asc', 'CATEGORIES:Friends, Climbing,,');
    expect(parsed.cryptoKeys).toEqual({ k0: { uri: 'https://example.org/anna.asc', mediaType: 'application/pgp-keys', contexts: undefined } });
    expect(parsed.keywords).toEqual({ Friends: true, Climbing: true });
  });

  it('ignores structural properties and unknown ones', () => {
    const parsed = cardWith('CLIENTPIDMAP:1;urn:uuid:x', 'X-UNKNOWN:value');
    expect(Object.keys(parsed).sort()).toEqual(['addressBookIds', 'id', 'name']);
  });
});

describe('vCard 3.0 media named by a format token', () => {
  it('keep the format of a logo like that of a photo', () => {
    const parsed = cardWith('PHOTO;ENCODING=b;TYPE=BMP:Qk0=', 'LOGO;ENCODING=b;TYPE=BMP:Qk0=', 'LOGO;ENCODING=b;TYPE=HEIC:AAAA');
    expect(Object.values(parsed.media ?? {}).map((m) => [m.kind, m.mediaType, m.uri])).toEqual([
      ['photo', 'image/bmp', 'data:image/bmp;base64,Qk0='],
      ['logo', 'image/bmp', 'data:image/bmp;base64,Qk0='],
      ['logo', 'image/heic', 'data:image/heic;base64,AAAA'],
    ]);
  });
});

// Every kind of property the export writes, in the order it writes them.
const everyProperty = {
  id: 'c1',
  addressBookIds: {},
  uid: 'urn:uuid:0b6d',
  kind: 'individual',
  updated: '2025-07-28T12:17:00Z',
  created: '2024-01-02T03:04:05Z',
  name: { components: [{ kind: 'given', value: 'Anna' }, { kind: 'surname', value: 'Berg' }, { kind: 'surname2', value: 'Lund' }], isOrdered: true },
  nicknames: { n0: { name: 'Annie' } },
  emails: { e0: { address: 'anna@example.org', contexts: { work: true }, pref: 1 } },
  phones: { p0: { number: '+49 30 1234', contexts: { private: true }, features: { mobile: true }, pref: 2 } },
  organizations: { o0: { name: 'Example; Inc', units: [{ name: 'R&D' }] } },
  titles: { t0: { name: 'Lead', kind: 'title' }, t1: { name: 'Mentor', kind: 'role' } },
  addresses: { a0: { street: 'Main St 1', locality: 'Berlin', postcode: '10115', country: 'Germany', countryCode: 'DE', contexts: { work: true }, coordinates: '52.52;13.40', timeZone: 'Europe/Berlin' } },
  anniversaries: {
    a0: { kind: 'birth', date: { year: 1985, month: 4, day: 12 }, place: { fullAddress: 'Hamburg' } },
    a1: { kind: 'other', date: { month: 6, day: 1 } },
  },
  onlineServices: {
    u0: { uri: 'xmpp:anna@example.org', service: 'Jabber', contexts: { private: true } },
    u1: { uri: 'https://anna.example.org', contexts: { work: true }, pref: 1 },
  },
  keywords: { Friends: true },
  preferredLanguages: { l0: { language: 'de', pref: 1 } },
  relatedTo: { 'Ben Berg': { relation: { spouse: true } } },
  cryptoKeys: { k0: { uri: 'https://example.org/anna.asc', mediaType: 'application/pgp-keys', contexts: { work: true } } },
  personalInfo: { i0: { kind: 'expertise', value: 'Climbing', level: 'high' } },
  directories: { d0: { uri: 'ldap://example.org', kind: 'directory' } },
  links: { l0: { uri: 'mailto:contact@example.org', kind: 'contact', pref: 1 } },
  notes: { n0: { note: 'Line one\nline two' } },
  media: { m0: { kind: 'photo', uri: 'data:image/png;base64,iVBO' }, m1: { kind: 'logo', uri: 'https://example.org/logo.svg', mediaType: 'image/svg+xml' } },
  speakToAs: { grammaticalGender: 'feminine', pronouns: { p0: { pronouns: 'she/her' } } },
  calendarUri: 'https://example.org/cal',
  schedulingUri: 'mailto:anna@example.org',
  freeBusyUri: 'https://example.org/fb',
  source: 'https://example.org/anna.vcf',
} as unknown as ContactCard;

// A group: MEMBER lines go after its notes and before its media.
const climbingClub = {
  id: 'g1',
  addressBookIds: {},
  uid: 'urn:uuid:9f2a',
  kind: 'group',
  name: { full: 'Climbing club' },
  notes: { n0: { note: 'Tuesdays' } },
  members: { 'urn:uuid:0b6d': true, 'c7e1': true, gone: false },
  media: { m0: { kind: 'photo', uri: 'data:image/png;base64,iVBO' } },
} as unknown as ContactCard;

describe('vCard export', () => {
  it('writes the members of a group between its notes and its media', () => {
    expect(generateVCard([climbingClub]).split('\r\n')).toMatchInlineSnapshot(`
      [
        "BEGIN:VCARD",
        "VERSION:4.0",
        "PRODID:-//Bulwark Mail//Bulwark Webmail//EN",
        "UID:urn:uuid:9f2a",
        "KIND:group",
        "N:;;;;",
        "FN:Climbing club",
        "NOTE:Tuesdays",
        "MEMBER:urn:uuid:0b6d",
        "MEMBER:urn:uuid:c7e1",
        "PHOTO:data:image/png;base64,iVBO",
        "END:VCARD",
        "",
      ]
    `);
  });

  it('writes every property in a fixed order', () => {
    expect(generateVCard([everyProperty]).split('\r\n')).toMatchInlineSnapshot(`
      [
        "BEGIN:VCARD",
        "VERSION:4.0",
        "PRODID:-//Bulwark Mail//Bulwark Webmail//EN",
        "UID:urn:uuid:0b6d",
        "KIND:individual",
        "REV:20250728T121700Z",
        "N:Berg;Anna;;;",
        "FN:Anna Berg",
        "X-MAIDENNAME:Lund",
        "NICKNAME:Annie",
        "EMAIL;TYPE=WORK;PREF=1:anna@example.org",
        "TEL;TYPE=HOME,CELL;PREF=2:+49 30 1234",
        "ORG:Example\\; Inc;R&D",
        "TITLE:Lead",
        "ROLE:Mentor",
        "ADR;TYPE=WORK;CC=DE:;;Main St 1;Berlin;;10115;Germany",
        "BDAY:19850412",
        "BIRTHPLACE:Hamburg",
        "X-ABDATE:--0601",
        "IMPP;X-SERVICE-TYPE=Jabber;TYPE=HOME:xmpp:anna@example.org",
        "URL;TYPE=WORK;PREF=1:https://anna.example.org",
        "CATEGORIES:Friends",
        "LANG;PREF=1:de",
        "RELATED;VALUE=text;TYPE=spouse:Ben Berg",
        "KEY;TYPE=WORK;MEDIATYPE=application/pgp-keys:https://example.org/anna.asc",
        "EXPERTISE;LEVEL=expert:Climbing",
        "ORG-DIRECTORY:ldap://example.org",
        "CONTACT-URI;PREF=1:mailto:contact@example.org",
        "NOTE:Line one\\nline two",
        "PHOTO:data:image/png;base64,iVBO",
        "LOGO;VALUE=URI;MEDIATYPE=image/svg+xml:https://example.org/logo.svg",
        "GEO:geo:52.52,13.40",
        "TZ:Europe/Berlin",
        "GENDER:F;she/her",
        "CALURI:https://example.org/cal",
        "CALADRURI:mailto:anna@example.org",
        "FBURL:https://example.org/fb",
        "SOURCE:https://example.org/anna.vcf",
        "CREATED:20240102T030405Z",
        "END:VCARD",
        "",
      ]
    `);
  });
});

describe("addresses, labels and line breaks (issue #2521)", () => {
  const card = (extra: Partial<ContactCard>): ContactCard =>
    ({ id: "c1", addressBookIds: {}, name: { full: "Jane Doe", components: [{ kind: "given", value: "Jane" }, { kind: "surname", value: "Doe" }] }, ...extra });
  const linesOf = (contact: ContactCard) => generateVCard([contact]).replace(/\r\n /g, "").split("\r\n");
  const reread = (contact: ContactCard) => parseVCard(generateVCard([contact]))[0];
  const file = (...lines: string[]) => parseVCard(["BEGIN:VCARD", "VERSION:3.0", "FN:Jane Doe", ...lines, "END:VCARD"].join("\r\n"))[0];

  it("keeps the labels of one's own", () => {
    const read = reread(card({
      emails: { e: { address: "a@example.com", label: "Club" }, f: { address: "b@example.com" } },
      phones: { p: { number: "+491", label: "Boot" }, q: { number: "+492", features: { mobile: true } } },
      addresses: { a: { street: "Hafen 1", label: "Winter" } },
      onlineServices: { o: { uri: "https://example.com", label: "Blog" } },
    }));
    expect(Object.values(read.emails ?? {}).map((e) => e.label)).toEqual(["Club", undefined]);
    expect(Object.values(read.phones ?? {}).map((p) => [p.number, p.label])).toEqual([["+491", "Boot"], ["+492", undefined]]);
    expect(read.addresses?.a0?.label).toBe("Winter");
    expect(read.onlineServices?.u0).toMatchObject({ uri: "https://example.com", label: "Blog" });
  });

  it.each([
    ["DE", "Hauptstraße 5"],
    ["US", "5 Hauptstraße"],
  ])("writes the house number where %s puts it", (countryCode, street) => {
    const components = [{ kind: "name", value: "Hauptstraße" }, { kind: "number", value: "5" }, { kind: "locality", value: "Kiel" }];
    expect(linesOf(card({ addresses: { a: { countryCode, components } } }))).toContain(`ADR;CC=${countryCode}:;;${street};Kiel;;;`);
  });

  it("carries the PO box and the second address line out and in", () => {
    const line = "ADR:PO Box 12;3. OG;Hauptstraße 5;Kiel;;24103;Germany";
    const read = file(line);
    const values = read.addresses?.a0?.components?.map((c) => [c.kind, c.value]);
    expect(values).toContainEqual(["postOfficeBox", "PO Box 12"]);
    expect(values).toContainEqual(["apartment", "3. OG"]);
    expect(values).toContainEqual(["locality", "Kiel"]);
    expect(linesOf(read)).toContain(line);
  });

  it("writes an address that is only text", () => {
    expect(reread(card({ addresses: { a: { full: "Am Hafen 1\n24103 Kiel" } } })).addresses?.a0?.fullAddress).toBe("Am Hafen 1\n24103 Kiel");
  });

  it("keeps the space after a quoted-printable line break", () => {
    const note = (...lines: string[]) => file(...lines).notes?.n0?.note;
    expect(note("NOTE;ENCODING=QUOTED-PRINTABLE;CHARSET=UTF-8:=C3=A4=", " und Ende")).toBe("ä und Ende");
    expect(note("NOTE;QUOTED-PRINTABLE:Zeile=20=", "eins=", " und zwei")).toBe("Zeile eins und zwei");
    expect(note("NOTE;ENCODING=QUOTED-", " PRINTABLE;CHARSET=UTF-8:=C3=A4=", " und Ende")).toBe("ä und Ende");
    // Folded, not quoted-printable: a value may end in "=" there too.
    expect(note("NOTE:a=", " b")).toBe("a=b");
    expect(note("NOTE:a=", " b=", " c")).toBe("a=b=c");
  });

  it("keeps each address's time zone and coordinates when a card has two addresses", () => {
    const read = reread(card({
      addresses: {
        a0: { locality: "Berlin", coordinates: "52.5,13.4", timeZone: "Europe/Berlin" },
        a1: { locality: "Tokyo", coordinates: "35.6,139.7", timeZone: "Asia/Tokyo" },
      },
    }));
    expect(read.addresses?.a0).toMatchObject({ locality: "Berlin", coordinates: "52.5,13.4", timeZone: "Europe/Berlin" });
    expect(read.addresses?.a1).toMatchObject({ locality: "Tokyo", coordinates: "35.6,139.7", timeZone: "Asia/Tokyo" });

    const secondOnly = reread(card({
      addresses: {
        a0: { locality: "Berlin" },
        a1: { locality: "Tokyo", coordinates: "35.6,139.7", timeZone: "Asia/Tokyo" },
      },
    }));
    expect(secondOnly.addresses?.a0?.coordinates).toBeUndefined();
    expect(secondOnly.addresses?.a0?.timeZone).toBeUndefined();
    expect(secondOnly.addresses?.a1).toMatchObject({ locality: "Tokyo", coordinates: "35.6,139.7", timeZone: "Asia/Tokyo" });
  });

  it("keeps an online service's user handle through export and import", () => {
    const read = reread(card({
      onlineServices: {
        s0: { service: "Matrix", uri: "https://matrix.to/#/@jane:example.org", user: "@jane:example.org" },
      },
    }));
    expect(read.onlineServices?.u0).toMatchObject({
      service: "Matrix",
      uri: "https://matrix.to/#/@jane:example.org",
      user: "@jane:example.org",
    });
  });
});

describe("cards without a name of their own (issue #2578)", () => {
  const card = (extra: Partial<ContactCard>): ContactCard => ({ id: "c1", addressBookIds: {}, ...extra });

  it("exports FN and N for a card with only an address", () => {
    const vcf = generateVCard([card({ emails: { e: { address: "info@example.com" } } })]);
    expect(vcf).toContain("FN:info@example.com\r\n");
    expect(vcf).toMatch(/^N:/m);
  });

  it("takes an empty FN for no name", () => {
    const [parsed] = parseVCard("BEGIN:VCARD\r\nVERSION:3.0\r\nFN:\r\nEMAIL:info@example.com\r\nEND:VCARD");
    expect(parsed.name).toBeUndefined();
  });

  it("recognises an organization again, stored with or without the name standing in", () => {
    const organizations = { o: { name: "Acme Corp" } };
    const phones = { p: { number: "+49301" } };
    const name = { components: [{ kind: "given" as const, value: "Acme Corp" }], isOrdered: true, full: "Acme Corp" };
    expect(detectDuplicates([card({ organizations, phones })], [card({ id: "i1", organizations, phones, name })]).size).toBe(1);
  });
});
