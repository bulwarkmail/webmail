/**
 * Every fixture through the whole pipeline (extract, normalise, validate,
 * merge, resolve zones), compared field by field with the reviewed cards in
 * expected-cards.json. Real samples are the 11 card-relevant mails from
 * local-data/schema examples, redacted; synthetic ones are self-written.
 * Doubtful fixtures must give no card at all.
 */
import { describe, expect, it } from 'vitest';
import { loadAirportZones, needsAirportZones, readStructuredMailDetailed, resolveCards, type StructuredCard } from '..';
import expected from './fixtures/expected-cards.json';
import real from './fixtures/real-mails.json';
import { syntheticMails, type MailFixture } from './fixtures/synthetic-mails';

const fixtures: MailFixture[] = [...(real as MailFixture[]), ...syntheticMails];
const expectedById = expected as Record<string, StructuredCard[]>;

async function cardsOf(fixture: MailFixture): Promise<StructuredCard[]> {
  const cards = readStructuredMailDetailed(fixture.html, { mailDate: new Date(fixture.mailDate) }).cards;
  return needsAirportZones(cards) ? resolveCards(cards, await loadAirportZones()) : resolveCards(cards);
}

describe('structured mail fixtures', () => {
  it('has an expectation for every fixture and no stray ones', () => {
    expect(Object.keys(expectedById).sort()).toEqual(fixtures.map((f) => f.id).sort());
  });

  it.each(fixtures.map((f) => [f.id, f] as const))('%s', async (_id, fixture) => {
    expect(await cardsOf(fixture)).toEqual(expectedById[fixture.id]);
  });
});
