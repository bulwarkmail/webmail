// Area l of the assistant's host APIs, inside the plugin sandbox (see README.md).

import type { CallApi, RuntimeAdditions } from './runtime';
import type { MailListView, MailQueryOptions, MailQueryResult } from './l.types';
import { NETWORK_API_TIMEOUT_MS } from '../api-timeouts';

/** The methods this area adds to the plugin's api, by namespace. */
export function runtime(callApi: CallApi): RuntimeAdditions {
  return {
    email: {
      /**
       * Search the mail (email:read, 120 a minute): every given condition
       * has to match. Answers one page and how many messages match in all;
       * `position` pages on, `countOnly` answers the total alone. Flag
       * `mailQuery` in api.host.features.
       */
      query: (options?: MailQueryOptions) =>
        callApi('email.query', [options], NETWORK_API_TIMEOUT_MS) as Promise<MailQueryResult>,
      /**
       * The message list on screen (email:read, 60 a minute): its folder,
       * the search or filter in effect, its first 40 rows and the ticked
       * rows, as the app has them loaded. Flag `listView`.
       */
      getListView: () => callApi('email.getListView', []) as Promise<MailListView>,
    },
  };
}
