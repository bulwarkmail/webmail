import { describe, expect, it } from 'vitest';
import { displayText } from '../bidi';
import { shownSender, shownSenderName } from '../sender-name';

const REAL = 'x7@mailer.example';

describe('shownSenderName', () => {
  it('shows no other address than the sender\'s own', () => {
    expect(shownSenderName('Anna Berger <anna.berger@bank.example>', REAL)).toBe('Anna Berger');
    expect(shownSenderName('Anna Berger (anna.berger@bank.example)', REAL)).toBe('Anna Berger');
    expect(shownSenderName('Anna Berger <anna.berger@bank.example', REAL)).toBe('Anna Berger');
    expect(shownSenderName('PayPal service@paypal.example', REAL)).toBe('PayPal service');
    expect(shownSenderName('PayPal service＠paypal.example', REAL)).toBe('PayPal service');
    expect(shownSenderName('service\uff20paypal\uff0eexample', REAL)).toBe(REAL);
    expect(shownSenderName('PayPal service@paypal\u3002example', REAL)).toBe('PayPal service');
    expect(shownSenderName('service @ paypal.example', REAL)).toBe(REAL);
    expect(shownSenderName('PayPal <service @ paypal.example>', REAL)).toBe('PayPal');
    expect(shownSenderName('service @paypal.example Support', REAL)).toBe('service Support');
    expect(shownSenderName('service@paypal.example', REAL)).toBe(REAL);
    expect(shownSenderName('"service@paypal.example"', REAL)).toBe(REAL);
    expect(shownSenderName('<service@paypal.example>', REAL)).toBe(REAL);
    expect(shownSenderName('service@paypal.example', undefined)).toBe('');
  });

  it('keeps a list\'s words around the address it stands in for', () => {
    expect(shownSenderName("'anna@corp.example' via Team", 'team@groups.example')).toBe("'anna' via Team");
  });

  it('keeps an at sign that is a word, and the sender\'s own domain', () => {
    expect(shownSenderName('Support @ Acme GmbH', REAL)).toBe('Support @ Acme GmbH');
    expect(shownSenderName('Anna (Vertrieb @ Berlin)', REAL)).toBe('Anna (Vertrieb @ Berlin)');
    expect(shownSenderName('News @ Mailer.example', REAL)).toBe('News @ Mailer.example');
    expect(shownSenderName('\u5c71\u7530@\u6771\u4eac\u3002', REAL)).toBe('\u5c71\u7530@\u6771\u4eac\u3002');
  });

  it('keeps the sender\'s own address, whatever its letter case', () => {
    expect(shownSenderName('X7@Mailer.example', REAL)).toBe('X7@Mailer.example');
    expect(shownSenderName('Support x7@mailer.example', REAL)).toBe('Support x7@mailer.example');
    expect(shownSenderName('info@bücher.example', 'info@xn--bcher-kva.example')).toBe('info@bücher.example');
  });

  it('draws a run of blanks as one space', () => {
    expect(shownSenderName(`PayPal${'\u00a0'.repeat(80)}.`, REAL)).toBe('PayPal .');
    expect(shownSenderName(`PayPal${'\u2003\u2800\u3164'.repeat(20)}`, REAL)).toBe('PayPal');
    expect(shownSenderName(' Ann\n Berger ', REAL)).toBe('Ann Berger');
    expect(shownSenderName(`PayPal${'\u115f\u1160'.repeat(40)}(safe)`, REAL)).toBe('PayPal (safe)');
  });

  it('leaves ordinary names as they are', () => {
    for (const name of ['Anna Berger', "Conan O'Brien", 'Müller, Jörg (Vertrieb)', 'Anna (@anna)', '田中 太郎', 'سارة أحمد', 'فاطمه می\u200cخواهد', 'Team \u{1f469}\u200d\u{1f4bb}', 'ACME [Support]', 'a@b']) {
      expect(shownSenderName(name, REAL)).toBe(name);
    }
  });

  it('answers a very long name in time', () => {
    const start = performance.now();
    for (const name of ['<'.repeat(200_000), 'a@'.repeat(100_000), 'a.'.repeat(100_000), ' '.repeat(200_000) + 'x', '<a@'.repeat(70_000), ' @ '.repeat(70_000), '@ a'.repeat(70_000)]) shownSenderName(name, REAL);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe('shownSender', () => {
  it('changes the name only, and returns the same object when there is nothing to change', () => {
    const plain = { name: 'Ann', email: REAL };
    expect(shownSender(plain)).toBe(plain);
    expect(shownSender({ name: 'Ann <ann@bank.example>', email: REAL })).toEqual({ name: 'Ann', email: REAL });
    expect(shownSender(undefined)).toBeUndefined();
  });
});

describe('displayText', () => {
  it('takes out what turns text around or hides in it', () => {
    expect(displayText('Invoice \u202egpj.exe')).toBe('Invoice gpj.exe');
    expect(displayText('\u202a\u202b\u202c\u202dPay\u200b\u2060\ufeffPal')).toBe('PayPal');
  });

  it('keeps what right-to-left text, Persian and emoji need', () => {
    for (const text of ['\u2067שלום\u2069 (Anna)', 'שלום\u200f!', '\u200eAnna', 'می\u200cخواهم', 'क्\u200dष', '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}', '\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}', '\u2764\ufe0f']) {
      expect(displayText(text)).toBe(text);
    }
  });
});

// An address reads the same with a dot that only looks like one, or with a
// character nobody sees beside it.
describe('an address written to look like one', () => {
  it.each(['bank\u2024\u200ccom', 'bank\u2024\u00adcom', 'bank\u2027com', 'bank\u00b7com', 'bank\ua4f8com'])('is taken out of the name: ceo@%s', (domain) => {
    expect(shownSenderName(`CEO <ceo@${domain}>`, 'mallory@evil.test')).toBe('CEO');
    expect(shownSenderName(`ceo@${domain}`, 'mallory@evil.test')).toBe('mallory@evil.test');
  });
});

// Middle dots and full-width signs are ordinary in names of many languages.
describe('a name that only looks a little like an address', () => {
  it.each([
    '店長＠ザ・ボディショップ', '営業部@ソニー・ミュージック', '楽天＠ショップ', 'サポート＠ヤマト・ホームコンビニエンス', '山田 太郎＠営業・企画', 'カスタマー@ジェイ・エス・ビー',
    '田中＠東京･本社', '佐藤 花子 ＠ 経理・総務部', 'Info@Col·legi', 'info @ Col·legi de Metges', 'Consell @ Il·lustració', 'Marta @ Paral·lel', 'Secretaria@Col·la', 'Pau@Cel·la·Nova',
    'Ann @ Rock•Paper', 'Anna Müller @ Example', 'support@Example', 'Ann (@ann.bsky)', 'Team Ä @ Café', 'अनु @ राम', 'Jos@Home', 'Δημήτρης @ Αθήνα·Κέντρο', 'Иван @ Москва·Центр',
    'Zoë @ Haus•Garten', 'Søren @ Blå·Huset', 'José @ Peña•Flor', 'Łukasz @ Dom·Kultury', 'Nguyễn @ Hà·Nội', 'Ahmet @ İstanbul•Ofis', 'שרה @ תל·אביב', 'أحمد @ مكتب·القاهرة', '김민수＠서울·본사',
    '王芳＠北京·总部', 'สมชาย @ กรุงเทพ•สาขา', 'Alex @ Studio·Nine', 'Kim @ Bits⋅Bytes', 'Lee @ A∙B', 'Mia @ Salt‧Pepper', 'Sam @ Fish•Chips', 'Noor @ R·A·D',
    'Elena @ Bar·Restaurant', 'Olga @ Кафе•Бар', 'Nikos @ Ταβέρνα·Νίκος', 'Jan @ Jan•Piet', 'Chef @ La•Piazza', 'DJ @ Club•Nova', 'Yuki @ ドット・コム', 'Ana @ Sol·Mar', 'Tom @ 9·Lives', 'Eva @ Vis·a·Vis',
    'Tom @ Rock·It', 'Info@Drop·In', 'Ann@Pop•Shop',
  ])('stays as written: %s', (name) => {
    expect(shownSenderName(name, 'shop@mail.example')).toBe(name);
  });

  it.each(['bank\u2027com', 'paypal\u00b7de', 'bank\u30fbcom', 'sub\u2022bank\u2022co\u2022uk', '\u0431\u0430\u043d\u043a\u00b7ru'])('is taken out where it reads as a domain: ceo@%s', (domain) => {
    expect(shownSenderName(`CEO <ceo@${domain}>`, 'mallory@evil.test')).toBe('CEO');
  });
});
