/**
 * How the webmail's OAuth client proves itself to a provider: the client
 * secret goes in the `Authorization` header (`client_secret_basic`) or in the
 * form body (`client_secret_post`), RFC 6749 section 2.3.1.
 */

export const TOKEN_AUTH_METHODS = ['auto', 'client_secret_basic', 'client_secret_post'] as const;
/** The setting, `oauthTokenAuthMethod` and a server entry's `oauth.tokenAuthMethod`. */
export type TokenAuthMethod = typeof TOKEN_AUTH_METHODS[number];
export type SecretMethod = Exclude<TokenAuthMethod, 'auto'>;

export function isTokenAuthMethod(value: unknown): value is TokenAuthMethod {
  return (TOKEN_AUTH_METHODS as readonly unknown[]).includes(value);
}

/**
 * The way a secret goes to a provider that announces `supported`
 * for the endpoint (`token_endpoint_auth_methods_supported`). Automatic takes the header only
 * where the provider lists it and doesn't list the body. Without a list it is
 * the body, although RFC 8414 names the header as the default: providers that
 * announce nothing have always got it there.
 */
export function secretMethod(setting: unknown, supported: readonly string[] | undefined): SecretMethod {
  if (setting === 'client_secret_basic' || setting === 'client_secret_post') return setting;
  return supported?.includes('client_secret_basic') && !supported.includes('client_secret_post')
    ? 'client_secret_basic'
    : 'client_secret_post';
}

/** A form request to a token or revocation endpoint. */
export interface OAuthRequest {
  headers: Record<string, string>;
  body: string;
  /** How the client proved itself, for the log. */
  clientAuth: SecretMethod | 'none';
  /** What the provider announces for the endpoint, for the log. */
  providerSupports?: readonly string[] | 'not announced';
}

const formEncode = (value: string) => new URLSearchParams([['', value]]).toString().slice(1);

/**
 * The request for `fields` from a client. With the header neither the secret
 * nor the client id is in the body; without a secret (a public client) the
 * id alone is.
 */
export function oauthRequest(
  fields: Record<string, string>,
  client: { id: string; secret: string; method: SecretMethod },
): OAuthRequest {
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded' };
  const body = new URLSearchParams(fields);
  if (client.secret && client.method === 'client_secret_basic') {
    headers.Authorization = `Basic ${btoa(`${formEncode(client.id)}:${formEncode(client.secret)}`)}`;
    return { headers, body: body.toString(), clientAuth: client.method };
  }
  body.set('client_id', client.id);
  if (client.secret) body.set('client_secret', client.secret);
  return { headers, body: body.toString(), clientAuth: client.secret ? client.method : 'none' };
}
