import { loadAirportZones, readStructuredMailDetailed, resolveCards, type StructuredCard } from '@/lib/structured-mail';

/** An HTML mail that carries these schema.org items. */
export const page = (...items: unknown[]) => `<html><head>${items.map((item) => `<script type="application/ld+json">${JSON.stringify(item)}</script>`).join('')}</head><body><p>Hello</p></body></html>`;

/** The cards the reader makes of such a mail. */
export async function cardsOf(...items: unknown[]): Promise<StructuredCard[]> {
  return resolveCards(readStructuredMailDetailed(page(...items), { mailDate: new Date('2026-11-01T09:00:00Z') }).cards, await loadAirportZones());
}
