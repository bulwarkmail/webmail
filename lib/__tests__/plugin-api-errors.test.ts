import { describe, expect, it } from 'vitest';
import { SendUnconfirmedError } from '../jmap/email-submission';
import { RequestTimeoutError } from '../jmap/core/errors';
import { SEND_UNCONFIRMED_CODE, apiErrorFields, apiErrorFromHost, apiTimeoutError } from '../plugin-sandbox/api-errors';

// A sandboxed plugin gets a plain Error for a failed api call: `instanceof`
// does not cross the bridge. An unconfirmed raw send has to stay
// recognisable, by name and code, or the plugin may send it again.

/** What the plugin sees for an error thrown on the host. */
const acrossTheBridge = (error: unknown) => apiErrorFromHost(JSON.parse(JSON.stringify(apiErrorFields(error))));

describe('api errors across the sandbox bridge', () => {
  it('keeps the name and code of an unconfirmed send', () => {
    const seen = acrossTheBridge(new SendUnconfirmedError(false));
    expect(seen.name).toBe('SendUnconfirmedError');
    expect((seen as Error & { code?: string }).code).toBe(SEND_UNCONFIRMED_CODE);
    expect(seen.message).toContain('Send confirmation was not received.');
  });

  it('passes other errors as their message only', () => {
    const seen = acrossTheBridge(new RequestTimeoutError(30_000));
    expect(seen.name).toBe('Error');
    expect((seen as Error & { code?: string }).code).toBeUndefined();
    expect(seen.message).toBe('Request timed out after 30s');
  });

  it('takes no name from the host that it does not know', () => {
    const seen = apiErrorFromHost({ error: 'x', errorName: 'TypeError', errorCode: SEND_UNCONFIRMED_CODE });
    expect(seen.name).toBe('Error');
  });

  // The host may still be sending when the sandbox stops waiting.
  it.each(['jmap.sendRaw', 'jmap.submitRaw'])('reports a %s the host did not answer in time as unconfirmed', method => {
    const seen = apiTimeoutError(method, 30_000);
    expect(seen.name).toBe('SendUnconfirmedError');
    expect((seen as Error & { code?: string }).code).toBe(SEND_UNCONFIRMED_CODE);
  });

  it('reports other api calls the host did not answer in time as a plain timeout', () => {
    const seen = apiTimeoutError('jmap.setKeyword', 30_000);
    expect(seen.name).toBe('Error');
    expect(seen.message).toBe('API call jmap.setKeyword timed out after 30s');
  });
});
