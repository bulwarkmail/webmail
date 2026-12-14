import { generateCodeChallenge, generateCodeVerifier, generateState } from '@/lib/oauth/pkce';

/** A new PKCE code flow: the verifier stays in the tab, the challenge and state go to the provider. */
export async function newPkceFlow(): Promise<{ verifier: string; challenge: string; state: string }> {
  const verifier = generateCodeVerifier();
  const challenge = await generateCodeChallenge(verifier);
  return { verifier, challenge, state: generateState() };
}

/** The provider's authorization URL for a PKCE code flow, up to its scope. */
export function authorizationRequest(endpoint: string, request: {
  clientId: string;
  redirectUri: string;
  scope?: string;
  state: string;
  challenge: string;
}): URL {
  const url = new URL(endpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', request.clientId);
  url.searchParams.set('redirect_uri', request.redirectUri);
  if (request.scope) url.searchParams.set('scope', request.scope);
  url.searchParams.set('state', request.state);
  url.searchParams.set('code_challenge', request.challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url;
}

/**
 * Who signs in on the provider's page: the address typed here, another
 * account for "Add account", and a fresh sign-in when the app asks for one.
 */
export function addSignInPrompt(url: URL, prompt: { loginHint?: string | null; addAccount: boolean; freshLogin: boolean }): void {
  if (prompt.loginHint) url.searchParams.set('login_hint', prompt.loginHint);
  if (prompt.addAccount) url.searchParams.set('prompt', 'select_account');
  if (prompt.freshLogin) url.searchParams.set('prompt', 'login');
}
