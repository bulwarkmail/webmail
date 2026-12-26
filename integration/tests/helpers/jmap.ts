/**
 * Minimal JMAP client for test setup/inspection against Stalwart.
 *
 * Uses global fetch (Node 18+). Not a full JMAP implementation — just the
 * pieces the integration tests need: authenticate, read/reset mailboxes,
 * create folders, and poll for delivery. Assertions on *server* state (via
 * this client) are kept separate from assertions on *UI* state (via the page),
 * so a failing test can tell whether the bug is in delivery or in the webmail's
 * sync.
 */
import { JMAP_URL } from './config';

const CORE = 'urn:ietf:params:jmap:core';
const MAIL = 'urn:ietf:params:jmap:mail';
const PRINCIPALS = 'urn:ietf:params:jmap:principals';
const SUBMISSION = 'urn:ietf:params:jmap:submission';
const FILENODE = 'urn:ietf:params:jmap:filenode';

/** Rights granted on a shared mailbox (JMAP ACL). */
export const FULL_MAILBOX_RIGHTS = {
  mayReadItems: true,
  mayAddItems: true,
  mayRemoveItems: true,
  maySetSeen: true,
  maySetKeywords: true,
  mayCreateChild: true,
  mayRename: false,
  mayDelete: false,
  maySubmit: false,
};

interface JmapMailbox {
  id: string;
  name: string;
  role: string | null;
  parentId: string | null;
  totalEmails: number;
  unreadEmails: number;
}

type MethodCall = [string, Record<string, unknown>, string];

export class JmapClient {
  private authHeader: string;
  private apiUrl: string;
  accountId = '';
  /** Account that holds this user's Files drive (FileNode). On Stalwart's
   *  personal mailboxes this equals the mail account, but read it from the
   *  session so the helper stays correct if that ever diverges. */
  filesAccountId = '';
  /** Stalwart 1.0 (File Storage draft 18) wants `@type` on a FileNode create. */
  private typedFileNodes = false;
  /** Every account visible in this user's session (own + shared/group),
   *  keyed by accountId -> account name (its email address). */
  accounts: Record<string, string> = {};

  private constructor(private email: string, password: string) {
    this.authHeader = 'Basic ' + Buffer.from(`${email}:${password}`).toString('base64');
    // Stalwart advertises apiUrl on its configured hostname (mail.example.org);
    // rewrite onto the reachable origin, exactly as the app client does.
    this.apiUrl = `${JMAP_URL}/jmap/`;
  }

  static async connect(email: string, password: string): Promise<JmapClient> {
    const c = new JmapClient(email, password);
    const res = await fetch(`${JMAP_URL}/jmap/session`, {
      headers: { Authorization: c.authHeader },
    });
    if (!res.ok) throw new Error(`JMAP session failed for ${email}: ${res.status}`);
    const session = await res.json();
    const primary = session.primaryAccounts?.[MAIL];
    if (!primary) throw new Error(`No mail account for ${email} in JMAP session`);
    c.accountId = primary;
    c.filesAccountId = session.primaryAccounts?.[FILENODE] ?? primary;
    c.typedFileNodes = 'supportedNodeTypes' in
      (session.accounts?.[c.filesAccountId]?.accountCapabilities?.[FILENODE] ?? {});
    c.accounts = Object.fromEntries(
      Object.entries(session.accounts ?? {}).map(([id, a]) => [id, (a as { name: string }).name]),
    );
    return c;
  }

  /**
   * `accountCapabilities` of one account as advertised in the JMAP session.
   * Read live rather than cached at connect(), so a test can assert on what
   * the server says about a shared account (e.g. delayed-send support).
   */
  async sessionAccountCapabilities(accountId: string): Promise<Record<string, unknown>> {
    const res = await fetch(`${JMAP_URL}/jmap/session`, { headers: { Authorization: this.authHeader } });
    if (!res.ok) throw new Error(`JMAP session failed: ${res.status}`);
    const session = await res.json();
    return session.accounts?.[accountId]?.accountCapabilities ?? {};
  }

  /** Names (email addresses) of the shared/group accounts this user can access,
   *  i.e. everything in the session except the user's own primary account. */
  sharedAccountNames(): string[] {
    return Object.entries(this.accounts)
      .filter(([id]) => id !== this.accountId)
      .map(([, name]) => name);
  }

  /** Resolve an account visible in this session by its JMAP display name. */
  accountIdByName(name: string): string {
    const entry = Object.entries(this.accounts).find(([, accountName]) => accountName === name);
    if (!entry) throw new Error(`No account named ${name} in JMAP session`);
    return entry[0];
  }

  async request(methodCalls: MethodCall[], using: string[] = [CORE, MAIL, SUBMISSION]): Promise<any> {
    const res = await fetch(this.apiUrl, {
      method: 'POST',
      headers: { Authorization: this.authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ using, methodCalls }),
    });
    if (!res.ok) throw new Error(`JMAP request failed: ${res.status} ${await res.text()}`);
    return res.json();
  }

  /** All sending identities of this account. */
  async identities(): Promise<Array<{ id: string; name: string; email: string }>> {
    const r = await this.request([['Identity/get', { accountId: this.accountId }, '0']], [CORE, SUBMISSION]);
    return r.methodResponses[0][1].list;
  }

  /**
   * Ensure a second sending identity `name <email>` exists (idempotent by
   * name). Returns its id. Used to make the composer's From selector appear so
   * a changed sender can be exercised.
   */
  async ensureIdentity(name: string, email: string): Promise<string> {
    const existing = (await this.identities()).find((i) => i.name === name);
    if (existing) return existing.id;
    const r = await this.request(
      [['Identity/set', { accountId: this.accountId, create: { alt: { name, email, replyTo: null } } }, '0']],
      [CORE, SUBMISSION],
    );
    const created = r.methodResponses[0][1].created?.alt;
    if (!created) throw new Error(`Identity/set failed: ${JSON.stringify(r.methodResponses[0][1])}`);
    return created.id;
  }

  /** Resolve another user's principal id (needed as the key in `shareWith`). */
  async principalIdByEmail(email: string): Promise<string> {
    const r = await this.request(
      [
        ['Principal/query', { accountId: this.accountId, filter: { email } }, '0'],
        ['Principal/get', { accountId: this.accountId, '#ids': { resultOf: '0', name: 'Principal/query', path: '/ids' } }, '1'],
      ],
      [CORE, PRINCIPALS],
    );
    const [method, result] = r.methodResponses[0];
    if (method === 'error') {
      // Stalwart 1.0 answers `forbidden` ("The administrator has disabled
      // directory queries.") unless the Sharing setting allowDirectoryQueries
      // is on; the account plan turns it on.
      const hint = result.type === 'forbidden'
        ? ' Is Sharing.allowDirectoryQueries on (see stalwart/plan-accounts.ndjson.tpl)?'
        : '';
      throw new Error(`Principal/query for ${email} failed: ${result.type}: ${result.description ?? ''}${hint}`);
    }
    const list = (r.methodResponses[1][1].list ?? []) as Array<{ id: string; email?: string }>;
    const match = list.find((p) => p.email === email) ?? list[0];
    if (!match) throw new Error(`No principal found for ${email}`);
    return match.id;
  }

  /**
   * Create a folder in this account and share it with `granteeEmail`. Returns
   * the new mailbox id. The grantee then sees this account as a shared account
   * in their JMAP session.
   */
  async createSharedFolder(name: string, granteeEmail: string): Promise<string> {
    const principalId = await this.principalIdByEmail(granteeEmail);
    const r = await this.request([
      ['Mailbox/set', {
        accountId: this.accountId,
        create: { shared: { name, shareWith: { [principalId]: FULL_MAILBOX_RIGHTS } } },
      }, '0'],
    ]);
    const created = r.methodResponses[0][1].created?.shared;
    if (!created) throw new Error(`createSharedFolder failed: ${JSON.stringify(r.methodResponses[0][1])}`);
    return created.id;
  }

  /** Grant `granteeEmail` access to an existing mailbox of this account. */
  async shareMailbox(mailboxId: string, granteeEmail: string): Promise<void> {
    const principalId = await this.principalIdByEmail(granteeEmail);
    await this.request([
      ['Mailbox/set', {
        accountId: this.accountId,
        update: { [mailboxId]: { [`shareWith/${principalId}`]: FULL_MAILBOX_RIGHTS } },
      }, '0'],
    ]);
  }

  /** Grant `granteeEmail` access to a system folder (by role) of this account. */
  async shareMailboxByRole(role: string, granteeEmail: string): Promise<string> {
    const mb = await this.mailboxByRole(role);
    if (!mb) throw new Error(`No ${role} mailbox to share`);
    await this.shareMailbox(mb.id, granteeEmail);
    return mb.id;
  }

  /**
   * Upload an RFC 5322 message and import it into this account's mailbox with
   * `role`, unread. A stand-in for SMTP delivery where submission is unreachable.
   */
  async importRaw(raw: string, role = 'inbox', accountId: string = this.accountId): Promise<string> {
    const up = await fetch(`${JMAP_URL}/jmap/upload/${accountId}/`, {
      method: 'POST',
      headers: { Authorization: this.authHeader, 'Content-Type': 'message/rfc822' },
      body: raw,
    });
    if (!up.ok) throw new Error(`JMAP upload failed: ${up.status}`);
    const { blobId } = await up.json();
    const mailbox = await this.mailboxByRole(role, accountId);
    if (!mailbox) throw new Error(`No ${role} mailbox`);
    const r = await this.request([['Email/import', {
      accountId,
      emails: { m: { blobId, mailboxIds: { [mailbox.id]: true }, keywords: {} } },
    }, '0']]);
    const created = r.methodResponses?.[0]?.[1]?.created?.m;
    if (!created) throw new Error(`Email/import failed: ${JSON.stringify(r.methodResponses).slice(0, 400)}`);
    return created.id as string;
  }

  /**
   * Sends a message from this account's own address with EmailSubmission and
   * files it under Sent, for the test servers where sendMail times out (their
   * SMTP has no TLS). `headers` are raw header values, e.g.
   * { 'SIO-Label': 'marking="INTERNAL"' }.
   */
  async submitMail(mail: { to: string[]; subject: string; text?: string; html?: string; headers?: Record<string, string> }): Promise<void> {
    const identities = await this.identities();
    const identity = identities.find((i) => i.email === this.email) ?? identities[0];
    const drafts = await this.mailboxByRole('drafts');
    const sent = await this.mailboxByRole('sent');
    const create: Record<string, unknown> = {
      mailboxIds: { [drafts!.id]: true },
      keywords: { $draft: true, $seen: true },
      from: [{ email: this.email }],
      to: mail.to.map((email) => ({ email })),
      subject: mail.subject,
      bodyValues: { t: { value: mail.text ?? 'Test message' }, ...(mail.html ? { h: { value: mail.html } } : {}) },
      textBody: [{ partId: 't', type: 'text/plain' }],
      ...(mail.html ? { htmlBody: [{ partId: 'h', type: 'text/html' }] } : {}),
    };
    for (const [name, value] of Object.entries(mail.headers ?? {})) create[`header:${name}:asRaw`] = ` ${value}`;
    const res = await this.request([
      ['Email/set', { accountId: this.accountId, create: { m: create } }, '0'],
      ['EmailSubmission/set', {
        accountId: this.accountId,
        create: { s: { identityId: identity.id, emailId: '#m' } },
        onSuccessUpdateEmail: { '#s': { [`mailboxIds/${drafts!.id}`]: null, [`mailboxIds/${sent!.id}`]: true, 'keywords/$draft': null } },
      }, '1'],
    ]);
    const created = res.methodResponses?.[0]?.[1]?.created?.m;
    const submitted = res.methodResponses?.[1]?.[1]?.created?.s;
    if (!created || !submitted) throw new Error(`Sending as ${this.email} failed: ${JSON.stringify(res.methodResponses).slice(0, 600)}`);
  }

  async mailboxes(accountId: string = this.accountId): Promise<JmapMailbox[]> {
    const r = await this.request([['Mailbox/get', { accountId }, '0']]);
    return r.methodResponses[0][1].list as JmapMailbox[];
  }

  async mailboxByRole(role: string, accountId: string = this.accountId): Promise<JmapMailbox | undefined> {
    return (await this.mailboxes(accountId)).find((m) => m.role === role);
  }

  async mailboxByName(name: string, accountId: string = this.accountId): Promise<JmapMailbox | undefined> {
    return (await this.mailboxes(accountId)).find((m) => m.name === name);
  }

  /** Create a folder (top-level) and return its id. Idempotent by name. */
  async createMailbox(name: string, parentId: string | null = null, accountId: string = this.accountId): Promise<string> {
    const existing = await this.mailboxByName(name, accountId);
    if (existing) return existing.id;
    const r = await this.request([
      ['Mailbox/set', { accountId, create: { new: { name, parentId } } }, '0'],
    ]);
    const created = r.methodResponses[0][1].created?.new;
    if (!created) throw new Error(`Mailbox/set create failed: ${JSON.stringify(r.methodResponses[0][1])}`);
    return created.id;
  }

  private async allEmailIds(accountId: string = this.accountId): Promise<string[]> {
    const r = await this.request([['Email/query', { accountId, limit: 5000 }, '0']]);
    return r.methodResponses[0][1].ids as string[];
  }

  /**
   * Reset a mailbox to a clean slate: destroy every message and delete any
   * non-system (custom) folder. System folders (Inbox/Sent/Trash/…) are kept.
   */
  async reset(accountId: string = this.accountId): Promise<void> {
    const ids = await this.allEmailIds(accountId);
    if (ids.length) {
      await this.request([['Email/set', { accountId, destroy: ids }, '0']]);
    }
    const custom = (await this.mailboxes(accountId)).filter((m) => !m.role);
    const byId = new Map(custom.map((mailbox) => [mailbox.id, mailbox]));
    const depth = (mailbox: JmapMailbox): number => {
      let result = 0;
      let parentId = mailbox.parentId;
      while (parentId && byId.has(parentId)) {
        result++;
        parentId = byId.get(parentId)!.parentId;
      }
      return result;
    };
    // Stalwart refuses to destroy a mailbox that still has children. Remove
    // custom trees leaf-first so tests that create nested folders cleanly reset.
    for (const mailbox of custom.sort((a, b) => depth(b) - depth(a))) {
      const r = await this.request([
        ['Mailbox/set', { accountId, onDestroyRemoveEmails: true, destroy: [mailbox.id] }, '0'],
      ]);
      const failure = r.methodResponses[0][1].notDestroyed?.[mailbox.id];
      if (failure) throw new Error(`Mailbox reset failed for ${mailbox.name}: ${JSON.stringify(failure)}`);
    }
  }

  /** Move an email so it lives solely in `toMailboxId`. */
  async moveEmail(emailId: string, toMailboxId: string): Promise<void> {
    await this.request([
      ['Email/set', { accountId: this.accountId, update: { [emailId]: { mailboxIds: { [toMailboxId]: true } } } }, '0'],
    ]);
  }

  /** Deliver-and-file: create/find a custom folder and drop a message id into it. */
  async moveEmailToFolder(emailId: string, folderName: string): Promise<string> {
    const id = await this.createMailbox(folderName);
    await this.moveEmail(emailId, id);
    return id;
  }

  /** Create a draft message (with the $draft keyword) in the Drafts folder. */
  async createDraft(subject: string, toEmail: string): Promise<string> {
    const drafts = await this.mailboxByRole('drafts');
    if (!drafts) throw new Error('No Drafts mailbox');
    const r = await this.request([
      ['Email/set', {
        accountId: this.accountId,
        create: {
          d: {
            mailboxIds: { [drafts.id]: true },
            keywords: { $draft: true },
            from: [{ email: this.email }],
            to: [{ email: toEmail }],
            subject,
            bodyValues: { b: { value: 'server-created draft body' } },
            textBody: [{ partId: 'b', type: 'text/plain' }],
          },
        },
      }, '0'],
    ]);
    const created = r.methodResponses[0][1].created?.d;
    if (!created) throw new Error(`createDraft failed: ${JSON.stringify(r.methodResponses[0][1])}`);
    return created.id;
  }

  /** Set or clear the $seen keyword on an email. */
  async setSeen(emailId: string, seen: boolean): Promise<void> {
    await this.request([
      ['Email/set', { accountId: this.accountId, update: { [emailId]: { [`keywords/$seen`]: seen ? true : null } } }, '0'],
    ]);
  }

  async setFlagged(emailId: string, flagged: boolean): Promise<void> {
    await this.request([
      ['Email/set', { accountId: this.accountId, update: { [emailId]: { [`keywords/$flagged`]: flagged ? true : null } } }, '0'],
    ]);
  }

  /** Look up an email id by subject within an optional mailbox. */
  async findEmailBySubject(subject: string, mailboxId?: string): Promise<any | undefined> {
    const filter: Record<string, unknown> = { subject };
    if (mailboxId) filter.inMailbox = mailboxId;
    const r = await this.request([
      ['Email/query', { accountId: this.accountId, filter }, '0'],
      ['Email/get', {
        accountId: this.accountId,
        '#ids': { resultOf: '0', name: 'Email/query', path: '/ids' },
        properties: ['id', 'subject', 'keywords', 'mailboxIds', 'from', 'to', 'preview'],
      }, '1'],
    ]);
    return r.methodResponses[1][1].list[0];
  }

  /** Poll until a message with `subject` is delivered (or throw on timeout). */
  async waitForEmail(subject: string, opts: { mailboxId?: string; timeoutMs?: number } = {}): Promise<any> {
    const deadline = Date.now() + (opts.timeoutMs ?? 15000);
    for (;;) {
      const found = await this.findEmailBySubject(subject, opts.mailboxId);
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`Timed out waiting for email "${subject}" (${this.email})`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  // ─── Files (JMAP FileNode) ────────────────────────────────────────────────

  /** Ids of every FileNode in this account's drive. */
  private async allFileNodeIds(): Promise<string[]> {
    const r = await this.request(
      [['FileNode/query', { accountId: this.filesAccountId, filter: {}, limit: 5000 }, '0']],
      [CORE, FILENODE],
    );
    return r.methodResponses[0][1].ids as string[];
  }

  /** Wipe the account's drive so a test starts from a known-empty root. */
  async resetFiles(): Promise<void> {
    const ids = await this.allFileNodeIds();
    if (!ids.length) return;
    await this.request(
      [['FileNode/set', { accountId: this.filesAccountId, destroy: ids }, '0']],
      [CORE, FILENODE],
    );
  }

  /**
   * Create a top-level directory FileNode and return its id. A directory is a
   * FileNode with no blob/type/size (server stores it with `file == null`),
   * mirroring how the app's createFileDirectory seeds one.
   */
  async createFileDirectory(name: string, parentId: string | null = null): Promise<string> {
    const props: Record<string, unknown> = { name };
    if (parentId !== null) props.parentId = parentId;
    if (this.typedFileNodes) props['@type'] = 'Directory';
    const r = await this.request(
      [['FileNode/set', { accountId: this.filesAccountId, create: { dir0: props } }, '0']],
      [CORE, FILENODE],
    );
    const created = r.methodResponses[0][1].created?.dir0;
    if (!created) throw new Error(`createFileDirectory failed: ${JSON.stringify(r.methodResponses[0][1])}`);
    return created.id as string;
  }
}
