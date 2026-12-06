// Area k of the assistant's host APIs: its permissions and its flags in
// api.host.features (see README.md). Pure: no imports from the app.

/** Permissions this area adds to ALL_PERMISSIONS: none, its calls need admin:config. */
export const PERMISSIONS = [] as const;

/** Flags this area adds to api.host.features. */
export interface AreaHostFeaturesK {
  /**
   * api.admin.hasSession and api.admin.openConfigPage: whether an admin
   * session is open in this browser, and the plugin's own page in the admin
   * area. Missing (false) on webmails before them.
   */
  adminSession?: boolean;
}

/** api.admin.hasSession: at most this many a minute. */
export const ADMIN_SESSION_CHECKS_PER_MINUTE = 30;

/** api.admin.openConfigPage: at most this many a minute. */
export const ADMIN_PAGE_OPENS_PER_MINUTE = 6;
