/**
 * The JMAP client as the sign-in tests need it: connects at once, holds one identity and no extra
 * features, with ids made from the user name. For `vi.mock`:
 *
 *   vi.mock('@/lib/jmap/client', () => import('./helpers/login-client'));
 *
 * A test that needs an answer of its own extends the class inside the factory.
 */
export class JMAPClient {
  constructor(public serverUrl: string, public username: string, public password = '') {}
  static withBearer(_serverUrl: string, _token: string, _username: string): JMAPClient { throw new Error('not used'); }
  async connect() {}
  disconnect() {}
  getUsername() { return this.username; }
  getSessionUsername() { return this.username; }
  getServerUrl() { return this.serverUrl; }
  getSessionSnapshot(): unknown {
    const id = this.getAccountId();
    return { primaryAccounts: { 'urn:ietf:params:jmap:mail': id }, accounts: { [id]: { isPersonal: true, accountCapabilities: { 'urn:ietf:params:jmap:principals:owner': { accountIdForPrincipal: id, principalId: id } } } } };
  }
  getAccountId() { return `acct-${this.getSessionUsername()}`; }
  async getIdentities(): Promise<unknown[]> {
    const name = this.getSessionUsername();
    return [{ id: `id-${name}`, email: name, name, mayDelete: false }];
  }
  getAuthHeader() { return 'Basic eA=='; }
  updateAccessToken(_token: string) {}
  onConnectionChange() {}
  onRateLimit() {}
  getRateLimitRemainingMs() { return 0; }
  supportsContacts() { return false; }
  supportsPrincipals() { return false; }
  supportsVacationResponse() { return false; }
  supportsCalendars() { return false; }
  supportsSieve() { return false; }
}

/** Signs in with a token too: the token is the account's address. */
export class TokenLoginClient extends JMAPClient {
  static withBearer(serverUrl: string, token: string): JMAPClient { return new this(serverUrl, token); }
}
