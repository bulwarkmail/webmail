import { describe, expect, it } from 'vitest';
import { detectLanguage } from '../language-detect';

describe('detectLanguage', () => {
  it('names a short German business mail', () => {
    expect(detectLanguage('Hallo,\n\nkurze Rückfrage zu Ihrem Angebot vom Montag.\n\nViele Grüße\nJana')).toBe('de');
    expect(detectLanguage('Können Sie mir bitte die Unterlagen schicken? Danke')).toBe('de');
  });

  it('keeps telling the other languages apart', () => {
    expect(detectLanguage('Hej Alice, tack för ditt snabba svar. Kan du skicka offerten till mig?')).toBe('sv');
    expect(detectLanguage('Bonjour Alice, je vous propose une réunion pour le lancement du projet.')).toBe('fr');
    expect(detectLanguage('Hi Alice, can we meet on Thursday? I have the notes for this week.')).toBe('en');
    expect(detectLanguage('Привет, как дела?')).toBe('ru');
  });

  it('reads words with letters outside Latin-1 as one word', () => {
    expect(detectLanguage('İçin teşekkürler, bugün değil.')).toBe('tr');
    expect(detectLanguage('Această ofertă expiră mâine.')).toBe('ro');
    expect(detectLanguage('Pošlu to přes kurýra.')).toBe('cs');
  });

  it('tells Danish, Norwegian and Swedish apart', () => {
    expect(detectLanguage('Hej Jens, tak for hjælpen. Kan du sende mig en kopi af aftalen? Venlig hilsen Mette')).toBe('da');
    expect(detectLanguage('Hei Jens, takk for hjelpen. Kan du sende meg en kopi av avtalen? Vennlig hilsen Mette')).toBe('no');
    expect(detectLanguage('Här är bilden av det som har hänt med bilen.')).toBe('sv');
  });

  it('names nothing without a hint', () => {
    expect(detectLanguage('OK')).toBeNull();
    expect(detectLanguage('')).toBeNull();
  });
});
