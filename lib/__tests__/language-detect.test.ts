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

  it('names nothing without a hint', () => {
    expect(detectLanguage('OK')).toBeNull();
    expect(detectLanguage('')).toBeNull();
  });
});
