/**
 * Module-level state the server is allowed to keep outside the shared store
 * (#1066), checked by lib/shared-store/__tests__/server-state-guard.test.ts.
 *
 * A new `let`, `new Map()` and the like in anything a route, the proxy or
 * instrumentation loads fails that test until it either goes through the
 * shared store (lib/shared-store) or is listed here with its class:
 *
 * - cache: a copy of something authoritative elsewhere; replicas may
 *   disagree for at most the time given in the reason.
 * - per-process: belongs to this process by nature (connection pools, log
 *   flags, the dev mock server, browser-only modules the server imports).
 * - store-backed: looks like local state, but in shared mode it lives in
 *   the shared store (the reason says how).
 */

export type StateClass = 'cache' | 'per-process' | 'store-backed';

export interface AllowedState {
  /** Repo-relative path and variable name, `file#name`. */
  site: string;
  class: StateClass;
  why: string;
}

export const SERVER_STATE_ALLOWLIST: AllowedState[] = [
  { site: 'lib/auth/stored-name.ts#saidNameless', class: 'per-process', why: 'whether this process has logged a token sign-in with no username from the mail server' },
  { site: 'lib/auth/slot-account.ts#accountInSlot', class: 'per-process', why: 'set by the browser\'s account list only, the server never looks an account up through it' },
  { site: 'lib/env-flag.ts#warned', class: 'per-process', why: 'which unknown on/off words this process has logged' },
  { site: 'app/api/dev-jmap/_mock/mail.ts#scheduledSubmissions', class: 'per-process', why: 'dev mock JMAP server, removed from the Docker build' },
  { site: 'app/api/dev-jmap/_mock/mail.ts#emailCreationIds', class: 'per-process', why: 'dev mock JMAP server' },
  { site: 'app/api/dev-jmap/_mock/mail.ts#emailStateVersion', class: 'per-process', why: 'dev mock JMAP server: Email state token' },
  { site: 'app/api/dev-jmap/_mock/mail.ts#mailboxStateVersion', class: 'per-process', why: 'dev mock JMAP server: Mailbox state token' },
  { site: 'app/api/dev-jmap/_mock/mail.ts#threadStateVersion', class: 'per-process', why: 'dev mock JMAP server: Thread state token' },
  { site: 'app/api/dev-jmap/_mock/mail.ts#submissionStateVersion', class: 'per-process', why: 'dev mock JMAP server: EmailSubmission state token' },
  { site: 'app/api/dev-jmap/_mock/mail.ts#emailChangeJournal', class: 'per-process', why: 'dev mock JMAP server: recent Email changes for Email/changes' },
  { site: 'app/api/dev-jmap/_mock/push.ts#pushSubscriptions', class: 'per-process', why: 'dev mock JMAP server' },
  { site: 'app/api/dev-jmap/_mock/protocol.ts#stateCounter', class: 'per-process', why: 'dev mock JMAP server' },
  { site: 'app/api/dev-jmap/_mock/contacts.ts#samplePhotos', class: 'per-process', why: 'dev mock JMAP server' },
  { site: 'app/api/dev-jmap/_mock/files.ts#uploadedBlobs', class: 'per-process', why: 'dev mock JMAP server' },
  { site: 'lib/admin/session.ts#badProxyDepthLogged', class: 'per-process', why: 'an unusable TRUSTED_PROXY_DEPTH, logged once per process' },
  { site: 'lib/admin/login-server.ts#reported', class: 'per-process', why: 'which DOMAIN_BRANDING entries with an unusable sign-in server were logged, once per process' },
  { site: 'lib/admin/mail-account-admin.ts#adminCheckCache', class: 'cache', why: 'what the mail server says about a credential for the admin check, 60 s per entry, capped at 1000' },
  { site: 'lib/admin/mail-account-admin.ts#pendingChecks', class: 'per-process', why: 'admin checks on their way to the mail server, so requests that come together share one' },
  { site: 'lib/oauth/slot-renewal.ts#redemptions', class: 'per-process', why: 'refresh token redemptions in flight or just done, 60 s, so a retry of this process gets the same tokens' },
  { site: 'lib/oauth/slot-renewal.ts#signedOut', class: 'per-process', why: 'refresh tokens this process signed out, 10 min, so its own renewing push preview does not write them back' },
  { site: 'app/api/favicon/route.ts#upstreamInFlight', class: 'per-process', why: 'caps this process\'s concurrent upstream fetches' },
  { site: 'app/api/favicon/route.ts#cache', class: 'cache', why: 'sender icons from a public service, 14 days' },
  { site: 'app/api/favicon/route.ts#negativeCache', class: 'cache', why: 'sender icons that failed, 1 day' },
  { site: 'app/api/remote-content/[token]/route.ts#inFlight', class: 'per-process', why: 'caps this process\'s concurrent remote picture fetches' },
  { site: 'app/api/remote-content/[token]/route.ts#pictureBudget', class: 'per-process', why: 'remote pictures held in this process\'s memory' },
  { site: 'app/api/inline-image/route.ts#inFlight', class: 'per-process', why: 'limits concurrent signature picture fetches in this process' },
  { site: 'app/api/inline-image/route.ts#imageBudget', class: 'per-process', why: 'signature images held in this process\'s memory' },
  { site: 'lib/remote-content-delegate.ts#lastWarning', class: 'per-process', why: 'the last configuration warning of the operator\'s remote content proxy, logged once per process' },
  { site: 'app/api/fetch-ical/route.ts#feedBudget', class: 'per-process', why: 'calendar feeds held in this process\'s memory' },
  { site: 'app/api/account/stalwart/jmap/route.ts#answerBudget', class: 'per-process', why: 'JMAP answers held in this process\'s memory' },
  { site: 'app/api/webdav/route.ts#listingBudget', class: 'per-process', why: 'WebDAV listings held in this process\'s memory' },
  { site: 'app/api/wkd-lookup/route.ts#keyBudget', class: 'per-process', why: 'key lookup answers held in this process\'s memory' },
  { site: 'app/api/wopi/files/[fileId]/contents/route.ts#saveBudget', class: 'per-process', why: 'documents being saved, held in this process\'s memory' },
  { site: 'lib/plugin-secrets/proxy.ts#uploadBudget', class: 'per-process', why: 'plugin uploads held in this process\'s memory' },
  { site: 'app/api/ready/route.ts#last', class: 'cache', why: 'the last store ping, 1 s, so probes can\'t flood the store' },
  { site: 'lib/translate-language-cache.ts#cached', class: 'cache', why: 'the languages the administrator\'s LibreTranslate offers, 1 h' },
  { site: 'lib/tracing/config.ts#globalThis:ACTIVE', class: 'per-process', why: 'whether this process registered the OpenTelemetry SDK at startup' },
  { site: 'lib/metrics/index.ts#tokenFile', class: 'cache', why: 'the token in METRICS_TOKEN_FILE, 30 s' },
  { site: 'lib/error-reporting/debug-ids.ts#cache', class: 'per-process', why: 'debug ids of the bundle files this process loaded, read from globalThis' },
  { site: 'lib/admin/audit.ts#requestIds', class: 'per-process', why: 'Weak keys tie fallback correlation IDs to one live request. Audit records persist in the audit store.' },
  { site: 'lib/admin/directory-keys.ts#keyringCache', class: 'cache', why: 'extension directory keys, 10 min; the anti-rollback record is in the store' },
  { site: 'lib/pqc/signature.ts#ED25519_PKCS8_PREFIX', class: 'per-process', why: 'a constant DER prefix' },
  { site: 'lib/pqc/signature.ts#nobleMlDsaModule', class: 'per-process', why: 'the loaded @noble/post-quantum module' },
  { site: 'lib/pqc/signature.ts#nobleEdModule', class: 'per-process', why: 'the loaded @noble/curves module' },
  { site: 'lib/pqc/signature.ts#halves', class: 'per-process', why: 'which signature halves this runtime has natively, probed once' },
  { site: 'lib/admin/paths.ts#cachedReadOnly', class: 'per-process', why: 'parsed ADMIN_CONFIG_READONLY env' },
  { site: 'lib/admin/registry-answer-cache.ts#globalThis:key', class: 'cache', why: 'what the proxy asks the plugin registry, 5 s, dropped when the store says it changed' },
  { site: 'lib/admin/provider-groups.ts#cache', class: 'cache', why: 'the groups an identity provider reports for a credential, 60 s per entry, capped at 1000' },
  { site: 'lib/admin/plugin-approvals.ts#maxPackageBytes', class: 'per-process', why: 'a limit tests can lower' },
  { site: 'lib/auth/bearer-identity.ts#cache', class: 'cache', why: 'bearer token identities, 60 s valid / 30 s invalid, capped at 1000' },
  { site: 'lib/auth/bearer-identity.ts#goodTokens', class: 'cache', why: 'bearer tokens that checked out, by HMAC, until they end or for an hour, capped at 5000; another replica checks again' },
  { site: 'lib/auth/bearer-identity.ts#refusedBudget', class: 'store-backed', why: 'createFailureBudget: shared counters in shared mode' },
  { site: 'lib/auth/client-address.ts#NOT_A_CLIENT', class: 'per-process', why: 'a constant address list built once' },
  { site: 'lib/auth/handoff-store.ts#createBudget', class: 'store-backed', why: 'createFailureBudget: shared counters in shared mode' },
  { site: 'lib/auth/handoff-store.ts#redeemBudget', class: 'store-backed', why: 'createFailureBudget: shared counters in shared mode' },
  { site: 'lib/auth/handoff-store.ts#desktopParkBudget', class: 'store-backed', why: 'createFailureBudget: shared counters in shared mode' },
  { site: 'lib/auth/web-app-handoff.ts#startBudget', class: 'store-backed', why: 'createFailureBudget: shared counters in shared mode' },
  { site: 'lib/auth/web-app-handoff.ts#redeemBudget', class: 'store-backed', why: 'createFailureBudget: shared counters in shared mode' },
  { site: 'lib/auth/session-age.ts#missingSecretLogged', class: 'per-process', why: 'log once per process' },
  { site: 'lib/auth/session-secret.ts#globalThis:SHARED_CACHE', class: 'store-backed', why: 'the generated secret read from the store at boot; it never changes' },
  { site: 'lib/auth/stalwart-password-login.ts#defaultClients', class: 'cache', why: 'Stalwart\'s public client id, 10 min; registration is deterministic' },
  { site: 'lib/auth/stalwart-password-login.ts#knownClients', class: 'cache', why: 'whether Stalwart knows a configured client id for old password-login stamps, 10 min' },
  { site: 'lib/auth/stalwart-password-login.ts#redirectFallbackSecretWarned', class: 'per-process', why: 'missing SESSION_SECRET warning for redirect-mismatch fallback, logged once per server per process' },
  { site: 'lib/auth/verify-budget.ts#verifyBudget', class: 'store-backed', why: 'createFailureBudget: shared counters in shared mode' },
  { site: 'app/api/auth/discover-server/route.ts#discoverBudget', class: 'store-backed', why: 'createFailureBudget: shared counters in shared mode' },
  { site: 'lib/auth/verify-budget.ts#loginBudget', class: 'store-backed', why: 'createFailureBudget: shared counters in shared mode' },
  { site: 'lib/auth/verify-budget.ts#adminSignInBudget', class: 'store-backed', why: 'createFailureBudget: shared counters in shared mode' },
  { site: 'lib/auth/verify-budget.ts#allowlist', class: 'per-process', why: 'LOGIN_RATE_LIMIT_ALLOWLIST as parsed from this process\'s environment' },
  { site: 'lib/bimi/lookup.ts#shared', class: 'cache', why: 'BIMI records and logos, 24 h / 6 h / 10 min' },
  { site: 'lib/bimi/roots.ts#parsed', class: 'per-process', why: 'pinned root certificates parsed once' },
  { site: 'lib/demo/demo-utils.ts#demoIdCounter', class: 'per-process', why: 'demo mode ids, no real data' },
  { site: 'lib/oauth/discovery.ts#metadataCache', class: 'cache', why: 'OAuth/OIDC discovery documents, 10 min' },
  { site: 'lib/oauth/discovery.ts#negativeCache', class: 'cache', why: 'failed discovery, 15 s back-off' },
  { site: 'lib/oauth/userinfo.ts#endpointCache', class: 'cache', why: 'userinfo endpoints from OIDC discovery documents, 10 min / 15 s after a failure, capped at 64' },
  { site: 'lib/oauth/discovery.ts#issuerFindingsLogged', class: 'per-process', why: 'issuer findings of the sign-in discovery, logged once per process' },
  { site: 'lib/plugin-sandbox/frame-origin.ts#label', class: 'per-process', why: 'browser-side state (the label from /api/config); the server only uses its parse and mapping helpers' },
  { site: 'lib/plugin-sandbox/sandbox-document.ts#cached', class: 'per-process', why: 'this build\'s sandbox asset manifest' },
  { site: 'lib/plugin-secrets/proxy.ts#windows', class: 'per-process', why: 'plugin proxy rate limit, documented as per replica (300 a minute each)' },
  { site: 'lib/plugin-secrets/proxy.ts#running', class: 'per-process', why: 'plugin proxy concurrency per replica' },
  { site: 'lib/security/url-guard.ts#publicDispatcher', class: 'per-process', why: 'connection pool' },
  { site: 'lib/security/url-guard.ts#proxiedDispatchers', class: 'per-process', why: 'connection pools per proxy' },
  { site: 'lib/security/url-guard.ts#privateHostDispatchers', class: 'per-process', why: 'connection pools per admin-entered intranet feed host' },
  { site: 'lib/telemetry/payload.ts#processStartedAt', class: 'per-process', why: 'this process\'s uptime' },
  { site: 'lib/telemetry/state.ts#warnedDefaultNotStored', class: 'per-process', why: 'log once per process' },
  { site: 'lib/tag-hex-color.ts#injected', class: 'per-process', why: 'the style rules a page has; the server only reads colour codes with it' },
  { site: 'lib/theme-color-meta.ts#enabled', class: 'per-process', why: 'browser-side module reached through a shared import' },
  { site: 'lib/theme-color-meta.ts#scheduled', class: 'per-process', why: 'browser-side module reached through a shared import' },
  { site: 'lib/third-party-mode.ts#state', class: 'per-process', why: 'browser-side state; the server only uses its parse helpers' },
  { site: 'lib/third-party-mode.ts#customFaviconUpstream', class: 'per-process', why: 'browser-side copy of /api/config; the server reads FAVICON_UPSTREAM_URL itself' },
  { site: 'lib/third-party-mode.ts#lastMode', class: 'per-process', why: 'browser-side state, read from localStorage; the server only uses its parse helpers' },
  { site: 'lib/trusted-authserv.ts#trusted', class: 'per-process', why: 'browser-side copy of /api/config; the server only uses its parse helpers' },
  { site: 'lib/trusted-authserv.ts#spamBlockTrusted', class: 'per-process', why: 'browser-side copy of /api/config; the server never sets or reads it' },
  { site: 'lib/trusted-authserv.ts#spamBlockChoice', class: 'per-process', why: 'browser-side copy of the Lite user\'s choice in Settings; the server never sets or reads it' },
  { site: 'lib/wopi/files.ts#blobUrlCache', class: 'cache', why: 'JMAP blob URL templates per server, 5 min' },
];
