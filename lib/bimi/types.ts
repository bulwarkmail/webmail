/** What /api/bimi?format=json answers for a From domain. Shared with the browser. */
export type BimiInfo =
  | {
      status: 'none';
      /** It couldn't be looked up now, which says nothing about the domain: ask again later. */
      notNow?: true;
    }
  | {
      /** `verified`: a VMC or CMC backs the logo. `self-asserted`: only the DNS record does. */
      status: 'verified' | 'self-asserted';
      /** VMC (registered or government mark) or CMC (prior use mark). */
      markType?: 'verified' | 'common';
      organization?: string;
      issuer?: string;
      /** The domain whose record names the logo: the From domain, or its organisational domain. */
      domain?: string;
    };
