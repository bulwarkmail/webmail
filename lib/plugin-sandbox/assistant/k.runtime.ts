// Area k of the assistant's host APIs, inside the plugin sandbox (see README.md).

import type { CallApi, RuntimeAdditions } from './runtime';

/** The methods this area adds to the plugin's api, by namespace. */
export function runtime(callApi: CallApi): RuntimeAdditions {
  return {
    admin: {
      /**
       * Whether an admin session is open in this browser (admin:config; 30
       * a minute). Only yes or no: not who the admin is or since when. The
       * mail user is not the admin, so a plugin can't tell otherwise.
       */
      hasSession: () =>
        callApi('admin.hasSession', []) as Promise<boolean>,
      /**
       * Open this plugin's own page in the admin area, where its settings
       * are, in a new tab (admin:config; 6 a minute). It takes no address:
       * the webmail makes it from the plugin's id. Call it from a click.
       */
      openConfigPage: () =>
        callApi('admin.openConfigPage', []) as Promise<boolean>,
    },
  };
}
