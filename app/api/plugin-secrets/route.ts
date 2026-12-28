import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { configManager } from '@/lib/admin/config-manager';
import { IMPERSONATION_GRANT_COOKIE, openImpersonationGrant } from '@/lib/impersonation/grant-cookie';
import { logger } from '@/lib/logger';
import { loggableError } from '@/lib/oauth/answer-summary';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { getLiveStalwartCredentials, getStalwartCredentials, type StalwartCredentials } from '@/lib/stalwart/credentials';
import { storedName } from '@/lib/auth/stored-name';
import { mayUseOrganisation } from '@/lib/auth/instance-details';
import { CREDENTIAL_ID_RE, checkInject, credentialOrigin, type UserCredentialSpec } from '@/lib/plugin-secrets/credentials';
import { appPasswordDescription, checkAppPasswordPermissions } from '@/lib/plugin-secrets/app-password-permissions';
import { makePluginAppPassword, revokePluginAppPassword } from '@/lib/plugin-secrets/app-password';
import { adminCredentialOrigins, adminCredentialStatus } from '@/lib/plugin-secrets/proxy';
import { declaringPlugin, declaringPlugins } from '@/lib/plugin-secrets/known-plugins';
import {
  VaultFullError,
  deleteAllUserCredentials,
  deleteUserCredentials,
  getUserCredential,
  listUserCredentials,
  putUserCredential,
  takeOverCredentials,
  type VaultUser,
} from '@/lib/plugin-secrets/vault';
import { storedDataUnavailableResponse } from '@/lib/stored-data-errors';
import { IS_DESKTOP_BUILD } from '@/lib/desktop/flag';
import { clearWipeProof, provenNames, setWipeProof } from '@/lib/plugin-secrets/wipe-proof';
import { EXTENSION_ID_RE } from '@/lib/admin/extension-id';
import { notAuthenticated } from '@/lib/api/responses';
import { readJsonBody } from '@/lib/api/json-body';
import { noStore } from '@/lib/api/no-store';

const MAX_SECRET_LENGTH = 4096;
interface CurrentUser {
  /** Whose connected accounts these are (storedName); null for a sign-in nothing is kept for. */
  user: VaultUser | null;
  /** They were filed under an address of the account before, and don't come along. */
  renamed: boolean;
  creds: StalwartCredentials;
}

/**
 * The login the request acts for. `disconnecting`: also one the mail server
 * refuses, so what a closed account left here can still be removed.
 */
async function currentUser(request: NextRequest, { disconnecting = false } = {}): Promise<CurrentUser | NextResponse> {
  await configManager.ensureLoaded();
  if (!configManager.getPolicy().features.pluginsEnabled) {
    return NextResponse.json({ error: 'Plugins are turned off' }, { status: 403 });
  }
  const creds = disconnecting ? await getStalwartCredentials(request) : await getLiveStalwartCredentials(request);
  if (!creds) return notAuthenticated();
  // Removing its own accounts stays open to any sign-in.
  if (!disconnecting && !(await mayUseOrganisation(request, creds))) {
    return NextResponse.json({ error: 'Plugins are turned off' }, { status: 403 });
  }
  try {
    const stored = await storedName(creds, request);
    if (stored === 'unavailable') return notNow();
    if (!stored) return { user: null, renamed: false, creds };
    const user = { username: stored.name, serverUrl: creds.serverUrl };
    await takeOverCredentials(user, stored.earlier);
    return { user, renamed: stored.renamed, creds };
  } catch (error) {
    const unavailable = storedDataUnavailableResponse(error);
    if (unavailable) return unavailable;
    throw error;
  }
}

const notNow = () => NextResponse.json(
  { error: 'The mail server could not confirm the sign-in' },
  { status: 503, headers: { 'Retry-After': '10' } },
);

function appPasswordsOn(): boolean {
  return configManager.get<boolean>('stalwartFeaturesEnabled', true);
}

/** GET /api/plugin-secrets[?plugin=<id>] - the user's connected accounts, without secrets. */
export const GET = noStore(async function GET(request: NextRequest) {
  const current = await currentUser(request);
  if (current instanceof NextResponse) return current;
  const { user, renamed, creds } = current;
  const pluginId = request.nextUrl.searchParams.get('plugin') ?? undefined;
  if (pluginId !== undefined && !EXTENSION_ID_RE.test(pluginId)) {
    return NextResponse.json({ error: 'Invalid plugin id' }, { status: 400 });
  }
  let credentials;
  try {
    credentials = user ? await listUserCredentials(user, pluginId) : [];
  } catch (error) {
    const unavailable = storedDataUnavailableResponse(error);
    if (unavailable) return unavailable;
    throw error;
  }
  // For one plugin, also say which of its admin credentials are set up, and
  // on which servers: the host page checks the links a plugin shows against
  // them (the plugin itself only gets yes/no, see proxyAccounts).
  const [admin, adminOrigins] = pluginId
    ? await Promise.all([adminCredentialStatus(pluginId), adminCredentialOrigins(pluginId)])
    : [[], []];
  const answer = NextResponse.json({ credentials, admin, adminOrigins, ...(renamed ? { renamed } : {}) });
  if (IS_DESKTOP_BUILD && user && credentials.length > 0) setWipeProof(answer, creds, user.username);
  return answer;
});

/**
 * POST /api/plugin-secrets - connect an account for a plugin.
 * Body: { pluginId, credentialId, label, origin, inject, username?, secret? }
 *
 * Sent by the host's own "Connect" dialog, where the user typed the secret
 * and saw which plugin and which server it is for. Without `secret` it only
 * records the approved server, for a sign-in flow that fills the secret in
 * later through the proxy.
 *
 * Body: { pluginId, credentialId, label, appPassword: true, permissions } for
 * a credential whose manifest says `appPassword`: the server makes the secret
 * itself, with only the permissions that manifest lists. `permissions` are
 * the ones the dialog showed; they must be the manifest's.
 */
export const POST = noStore(async function POST(request: NextRequest) {
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  const current = await currentUser(request);
  if (current instanceof NextResponse) return current;
  const { user, creds } = current;
  if (!user) return bad('The mail server names no user for this sign-in, so no account can be kept for it');

  const body: Record<string, unknown> = await readJsonBody(request);
  if (body === undefined) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  const { pluginId, credentialId, label, username, secret } = body;
  if (typeof pluginId !== 'string' || !EXTENSION_ID_RE.test(pluginId)) return bad('Invalid plugin id');
  if (typeof credentialId !== 'string' || !CREDENTIAL_ID_RE.test(credentialId)) return bad('Invalid credential id');
  if (typeof label !== 'string' || !label.trim() || label.length > 80) return bad('Invalid label');
  if (body.appPassword !== undefined) {
    if (body.appPassword !== true || username !== undefined || secret !== undefined || body.origin !== undefined) {
      return bad('An app password comes with nothing else');
    }
    const shown = body.permissions;
    if (!Array.isArray(shown) || !shown.every((name) => typeof name === 'string')) return bad('Invalid permissions');
    return connectAppPassword({ user, creds }, pluginId, credentialId, label.trim(), shown);
  }
  const origin = credentialOrigin(body.origin);
  const inject = checkInject(body.inject);
  if (!origin) return bad('The server address must start with https://');
  if (!inject) return bad('Invalid inject');
  if (username !== undefined && (typeof username !== 'string' || username.length > 256 || /[\r\n]/.test(username))) return bad('Invalid username');
  if (secret !== undefined && (typeof secret !== 'string' || !secret || secret.length > MAX_SECRET_LENGTH || /[\r\n]/.test(secret))) return bad('Invalid secret');

  // A credential belongs to a plugin this server knows declares it: without
  // that, any signed-in user could park a secret under a made-up plugin id
  // and use the proxy as a relay to any server. The manifest's own inject
  // and, when fixed, its origin are what count, not what the browser sent.
  const spec = (await declaringPlugin(pluginId, credentialId))?.spec;
  if (!spec) return NextResponse.json({ error: 'No such plugin credential' }, { status: 404 });
  if (spec.appPassword) return bad('The server makes this credential\'s app password');
  if (spec.origin && credentialOrigin(spec.origin) !== origin) return bad('This credential is only for the server its plugin names');

  try {
    await putUserCredential(user, pluginId, credentialId, {
      origin, inject: spec.inject, label: label.trim(),
      ...(typeof username === 'string' && username ? { username } : {}),
      ...(typeof secret === 'string' ? { secret } : {}),
    });
  } catch (error) {
    if (error instanceof VaultFullError) return NextResponse.json({ error: error.message }, { status: 409 });
    const unavailable = storedDataUnavailableResponse(error);
    if (unavailable) return unavailable;
    throw error;
  }
  const answer = NextResponse.json({ ok: true });
  if (IS_DESKTOP_BUILD) setWipeProof(answer, creds, user.username);
  return answer;
});

/**
 * Make an app password on the mail server the user is signed in to, with
 * their own session, and store it for the plugin. The secret never reaches
 * the browser. Connecting again replaces the app password made before.
 */
async function connectAppPassword({ user, creds }: { user: VaultUser; creds: StalwartCredentials }, pluginId: string, credentialId: string, label: string, shown: string[]) {
  const plugins = await declaringPlugins(pluginId, credentialId);
  if (plugins.length === 0) return NextResponse.json({ error: 'No such plugin credential' }, { status: 404 });
  // The user agreed to the permissions the dialog showed. With two approved
  // versions of a plugin the dialog may have read either manifest: the one
  // that lists exactly those permissions is the one agreed to.
  const agreed = plugins.find((known) => listsExactly(known.spec, shown));
  // None does: the first one says why not.
  const plugin = agreed ?? plugins[0];
  const { spec } = plugin;
  if (!spec.appPassword) return bad('This credential takes a password the user enters');
  // Checked again here, not only when the manifest was stored. One stored
  // before app passwords took a permission list has none: never make one
  // with the account's full rights.
  const listed = checkAppPasswordPermissions(spec.appPassword);
  if ('error' in listed) return bad(`The plugin's app password cannot be made: ${listed.error}`);
  if (!agreed) {
    return NextResponse.json({ error: 'The plugin asks for other permissions than the ones shown' }, { status: 409 });
  }
  if (!appPasswordsOn()) return NextResponse.json({ error: 'App passwords are not available on this server' }, { status: 403 });
  // A support session opens the mailbox with a short-lived app password; it
  // must not leave a lasting one behind.
  if (creds.slot === 0 && openImpersonationGrant((await cookies()).get(IMPERSONATION_GRANT_COOKIE)?.value)) {
    return NextResponse.json({ error: 'Not in a support session' }, { status: 403 });
  }
  const origin = credentialOrigin(creds.serverUrl);
  if (!origin) return bad('The mail server must be reached over https');
  if (spec.origin && credentialOrigin(spec.origin) !== origin) return bad('This credential is only for the server its plugin names');

  let before;
  try {
    before = await getUserCredential(user, pluginId, credentialId);
  } catch (error) {
    const unavailable = storedDataUnavailableResponse(error);
    if (unavailable) return unavailable;
    throw error;
  }
  let made: { id: string; secret: string; username: string };
  try {
    made = await makePluginAppPassword(creds, appPasswordDescription(plugin.name), listed.permissions);
  } catch (error) {
    // A parser's message would quote the mail server's answer.
    const message = loggableError(error);
    logger.warn('Plugin app password was not created', { error: message });
    return NextResponse.json({ error: `The mail server made no app password: ${message}` }, { status: 502 });
  }
  try {
    await putUserCredential(user, pluginId, credentialId, {
      origin, inject: spec.inject, label, username: made.username, secret: made.secret, appPasswordId: made.id,
    });
  } catch (error) {
    await revokePluginAppPassword(creds, made.id);
    if (error instanceof VaultFullError) return NextResponse.json({ error: error.message }, { status: 409 });
    const unavailable = storedDataUnavailableResponse(error);
    if (unavailable) return unavailable;
    throw error;
  }
  // So connecting again (a lost vault, a password the user deleted) leaves
  // no unused app passwords in the user's list.
  if (before?.appPasswordId && before.origin === origin) await revokePluginAppPassword(creds, before.appPasswordId);
  const answer = NextResponse.json({ ok: true });
  if (IS_DESKTOP_BUILD) setWipeProof(answer, creds, user.username);
  return answer;
}

/** DELETE /api/plugin-secrets?plugin=<id>[&credential=<id>] - disconnect. */
export const DELETE = noStore(async function DELETE(request: NextRequest) {
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  // An account dropped earlier, in the desktop app: no session cookie left, so it
  // takes the proof that account got while it had one (lib/plugin-secrets/wipe-proof.ts).
  const { searchParams } = request.nextUrl;
  const owner = searchParams.get('username');
  const server = searchParams.get('server');
  if (IS_DESKTOP_BUILD && searchParams.get('all') === 'true' && owner && server) {
    const named = { username: owner, serverUrl: server };
    const names = provenNames(request, named);
    if (names.length === 0) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    try {
      for (const username of names) await deleteAllUserCredentials({ ...named, username });
      const answer = NextResponse.json({ ok: true });
      clearWipeProof(answer, named);
      return answer;
    } catch (error) {
      const unavailable = storedDataUnavailableResponse(error);
      if (unavailable) return unavailable;
      throw error;
    }
  }
  // A wipe in the desktop app, where this server and its files are on the device.
  // On an instance they aren't the device's to remove.
  // Whatever name they lie under, also while the mail server can't be asked.
  if (IS_DESKTOP_BUILD && request.nextUrl.searchParams.get('all') === 'true') {
    const creds = await getStalwartCredentials(request);
    if (!creds) return notAuthenticated();
    try {
      const stored = await storedName(creds, request);
      const names = new Set([creds.username, ...provenNames(request, creds), ...(stored && stored !== 'unavailable' ? [stored.name, ...stored.earlier] : [])]);
      for (const username of names) await deleteAllUserCredentials({ username, serverUrl: creds.serverUrl });
      const answer = NextResponse.json({ ok: true });
      clearWipeProof(answer, creds);
      return answer;
    } catch (error) {
      const unavailable = storedDataUnavailableResponse(error);
      if (unavailable) return unavailable;
      throw error;
    }
  }
  const current = await currentUser(request, { disconnecting: true });
  if (current instanceof NextResponse) return current;
  const pluginId = request.nextUrl.searchParams.get('plugin') ?? '';
  const credentialId = request.nextUrl.searchParams.get('credential') ?? undefined;
  if (!EXTENSION_ID_RE.test(pluginId)) return bad('Invalid plugin id');
  if (credentialId !== undefined && !CREDENTIAL_ID_RE.test(credentialId)) return bad('Invalid credential id');
  const { user, creds } = current;
  if (!user) return NextResponse.json({ ok: true });
  let removed;
  try {
    removed = await deleteUserCredentials(user, pluginId, credentialId);
  } catch (error) {
    const unavailable = storedDataUnavailableResponse(error);
    if (unavailable) return unavailable;
    throw error;
  }
  // The app passwords the server made for them go too, on the server they
  // were made on.
  const origin = credentialOrigin(creds.serverUrl);
  for (const credential of removed) {
    if (credential.appPasswordId && credential.origin === origin && appPasswordsOn()) {
      await revokePluginAppPassword(creds, credential.appPasswordId);
    }
  }
  return NextResponse.json({ ok: true });
});

/** Whether the credential's app password is made with exactly the permissions `shown`. */
function listsExactly(spec: UserCredentialSpec, shown: string[]): boolean {
  const listed = spec.appPassword ? checkAppPasswordPermissions(spec.appPassword) : null;
  if (!listed || 'error' in listed) return false;
  return new Set(shown).size === listed.permissions.length && shown.every((name) => listed.permissions.includes(name));
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}
