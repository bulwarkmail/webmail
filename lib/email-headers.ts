import { AuthenticationResults } from './jmap/types';
import { parseUnsubscribeMailto, parseUnsubscribeUrls } from './validation';
import { toAsciiDomain } from './idn';
import { stalwartSpamHeaders, trustedAuthservIds } from './trusted-authserv';
import { firstHeaderValue, headerValues, type HeaderRecord } from '@/lib/header-value';

type SpfResult = 'pass' | 'fail' | 'softfail' | 'neutral' | 'none' | 'temperror' | 'permerror';
type SpfEntry = NonNullable<NonNullable<AuthenticationResults['spf']>['all']>[number];

/**
 * Severity ranking for SPF results. Higher = more severe / more actionable.
 * A hard `fail` is a definitive policy violation and must outrank ambiguous
 * states like `temperror`, so a spoofed message isn't softened to a
 * "temporary failure" headline when one identity hard-fails.
 */
const SPF_SEVERITY: Record<SpfResult, number> = {
  fail: 6,
  softfail: 5,
  permerror: 4,
  temperror: 3,
  neutral: 2,
  none: 1,
  pass: 0,
};

/**
 * Whether the authentication results indicate the visible From identity can't
 * be trusted (i.e. the message is likely spoofed). Used to suppress UI that
 * would otherwise imply the message legitimately came from one of the user's
 * own identities (e.g. the "via <identity>" badge).
 */
export function isAuthenticationSpoofed(auth?: AuthenticationResults): boolean {
  if (!auth) return false;
  // DMARC aligns the visible From with SPF/DKIM, so a DMARC fail is the
  // strongest single spoofing signal.
  if (auth.dmarc?.result === 'fail') return true;
  // Otherwise a hard SPF fail with no valid DKIM signature means the sender
  // isn't authorized for the envelope domain.
  if (auth.spf?.result === 'fail' && !hasDkimPass(auth)) return true;
  return false;
}

function hasDkimPass(auth: AuthenticationResults): boolean {
  return auth.dkim?.result === 'pass' || !!auth.dkim?.all?.some((entry) => entry.result === 'pass');
}

/**
 * Whether `candidate` is the From domain or a parent/child of it: the
 * relaxed alignment DMARC applies, without a public-suffix list.
 */
function alignedWith(fromDomain: string, candidate: string | undefined): boolean {
  const other = candidate ? domainOf(`@${candidate}`) : undefined;
  if (!other) return false;
  return other === fromDomain || other.endsWith(`.${fromDomain}`) || fromDomain.endsWith(`.${other}`);
}

/**
 * An SPF pass for the MAIL FROM identity whose domain aligns with the From
 * domain. Any sender can pass SPF for a domain of their own and still write
 * someone else's address in From; only an aligned pass says anything about
 * the visible sender. A HELO pass never does.
 */
function hasAlignedSpfPass(auth: AuthenticationResults, fromDomain: string): boolean {
  if (auth.spf?.all) {
    return auth.spf.all.some((entry) => entry.identity !== 'helo' && entry.result === 'pass' && alignedWith(fromDomain, entry.domain));
  }
  return auth.spf?.result === 'pass' && alignedWith(fromDomain, auth.spf.domain);
}

/** A DKIM pass for a signing domain that aligns with the From domain. */
function hasAlignedDkimPass(auth: AuthenticationResults, fromDomain: string): boolean {
  const entries = auth.dkim?.all ?? (auth.dkim ? [auth.dkim] : []);
  return entries.some((entry) => entry.result === 'pass' && alignedWith(fromDomain, entry.domain));
}

/**
 * Whether the receiving server's checks tie the message to the visible From
 * domain: an aligned DMARC, SPF or DKIM pass. Shared by the sender
 * verification notice and the calendar invitation trust assessment.
 */
export function hasAlignedAuthenticationPass(auth: AuthenticationResults | undefined, fromEmail: string | undefined): boolean {
  if (!auth || !fromEmail) return false;
  const domain = domainOf(fromEmail);
  if (!domain) return false;
  return auth.dmarc?.result === 'pass' || hasAlignedSpfPass(auth, domain) || hasAlignedDkimPass(auth, domain);
}

/**
 * SPF for the envelope sender (MAIL FROM) and whether that address is of the
 * From domain. True when the server names no domain; false when it only
 * checked the HELO name, which is no address.
 */
export function envelopeAlignment(auth: AuthenticationResults, fromEmail: string | undefined): { result?: string; aligned: boolean } {
  const entries = auth.spf?.all ?? (auth.spf ? [{ identity: undefined, ...auth.spf }] : []);
  const envelope = entries.find((entry) => entry.identity !== 'helo');
  if (!envelope) return { aligned: entries.length === 0 };
  const domain = fromEmail ? domainOf(fromEmail) : undefined;
  return { result: envelope.result, aligned: !envelope.domain || (!!domain && alignedWith(domain, envelope.domain)) };
}

function domainOf(address: string): string | undefined {
  const domain = address.slice(address.lastIndexOf('@') + 1).trim().toLowerCase().replace(/\.$/, '');
  // A dot with something on both sides, and nothing that can't be in a
  // domain; two checks, as one pattern splits a long name at every dot.
  const dot = domain.indexOf('.', 1);
  return /^[^\s<>@]+$/.test(domain) && dot > 0 && dot < domain.length - 1 ? domain : undefined;
}

/**
 * The original envelope domain of a Sender Rewriting Scheme address, or
 * undefined when `address` isn't one. A forwarder rewrites
 * `user@orig.example` to `SRS0=hash=tt=orig.example=user@forwarder`, and a
 * second forwarder to `SRS1=hash=forwarder==hash=tt=orig.example=user@...`.
 * Only the leading fields are split off: the local part may contain `=`.
 */
function srsOriginalDomain(address: string): string | undefined {
  const at = address.lastIndexOf('@');
  if (at < 0) return undefined;
  const fields = address.slice(0, at).split('=');
  const tag = fields[0].toUpperCase();
  // SRS0: tag, hash, timestamp, domain, local part...
  // SRS1: tag, hash, first forwarder, '', hash, timestamp, domain, local part...
  const index = tag === 'SRS0' ? 3 : tag === 'SRS1' && fields[3] === '' ? 6 : -1;
  if (index < 0 || fields.length <= index + 1) return undefined;
  return domainOf(`@${fields[index]}`);
}

export interface SenderVerification {
  /**
   * `failed`: the message fails the From domain's checks (see
   * isAuthenticationSpoofed). `unverified`: neither SPF nor DKIM passes, so
   * nothing ties the message to any domain, let alone the one in From.
   */
  status: 'failed' | 'unverified';
  /** Domain of the visible From address. */
  domain: string;
  /** Envelope (MAIL FROM) host, when it differs from `domain`. */
  sentFrom?: string;
}

/**
 * Whether the receiving server's checks back the visible From domain.
 * Returns null when they do, or when there are no results to judge by.
 *
 * DMARC alone can't answer this: mail-auth (Stalwart) only checks alignment
 * once SPF or DKIM passes, so a message that passes neither reports
 * `dmarc=none` even when the From domain publishes a policy. That is the
 * plainest kind of forgery, so it gets its own verdict here.
 */
export function getSenderVerification(
  auth: AuthenticationResults | undefined,
  fromEmail: string | undefined,
): SenderVerification | null {
  if (!auth || !fromEmail || (!auth.spf && !auth.dkim && !auth.dmarc)) return null;
  const domain = domainOf(fromEmail);
  if (!domain) return null;

  // Name the sender by a passing DKIM signature first: it survives
  // forwarding, where the envelope is the forwarder's. Otherwise use the
  // MAIL FROM identity (a HELO pass proves nothing about who wrote the
  // message), decoding an SRS rewrite back to the original envelope domain.
  const dkimPass = (auth.dkim?.all ?? (auth.dkim ? [auth.dkim] : []))
    .find((entry) => entry.result === 'pass' && entry.domain);
  const mailFrom = auth.spf?.all?.find((entry) => entry.identity === 'mailfrom');
  const envelope = mailFrom?.domain ?? auth.spf?.domain;
  const senderDomain = dkimPass?.domain
    ? domainOf(`@${dkimPass.domain}`)
    : envelope ? srsOriginalDomain(envelope) ?? domainOf(envelope) : undefined;
  const sentFrom = senderDomain && senderDomain !== domain ? senderDomain : undefined;

  if (isAuthenticationSpoofed(auth)) return { status: 'failed', domain, sentFrom };
  // Only a pass that aligns with the From domain counts: `spf=pass` for the
  // sender's own envelope domain under someone else's From is the forgery
  // this notice exists for, and a DKIM signature by a third domain is no
  // better. The DMARC verdict is `none` in both cases (no policy published).
  if (hasAlignedAuthenticationPass(auth, fromEmail)) return null;
  return { status: 'unverified', domain, sentFrom };
}

/**
 * `with` protocols (RFC 3848) that record an authenticated submission: the
 * client handed the message in after logging in, so whatever
 * Authentication-Results it carries below that hop are the client's own text.
 */
const SUBMISSION_PROTOCOL_RE = /\bwith\s+(?:UTF8)?(?:E?SMTP|LMTP)S?A\b/i;

/**
 * The host a Received line names as Stalwart's: Stalwart writes
 * `by <hostname> (Stalwart SMTP) with ...` for mail it takes in over SMTP
 * and for what its Sieve scripts generate, and the same hostname opens its
 * Authentication-Results header. Nothing but `with <protocol> id <id>` and
 * the date follow that clause, so it must end the line: a HELO name or an
 * envelope address that another server copies into its own line can spell
 * the same words, but never in the place of that server's id and date.
 * Lower case, without a trailing dot.
 */
const STALWART_RECEIVED_RE = /\bby\s+([^\s;()]+)\s+\(Stalwart SMTP\)\s+with\s+[a-z0-9]+\s+id\s+[a-z0-9]+\s*(?:;[^;]*)?$/i;

function stalwartReceivedHost(value: string): string | undefined {
  const host = STALWART_RECEIVED_RE.exec(value)?.[1];
  return host ? host.toLowerCase().replace(/\.$/, '') : undefined;
}

/**
 * The authserv-id an Authentication-Results header opens with (RFC 8601
 * 2.2), lower case and without a version. Undefined when the header opens
 * with a result instead, as some Microsoft 365 hops write it.
 */
export function authservId(value: string | undefined): string | undefined {
  const first = value ? splitResinfo(value)[0] : undefined;
  if (!first || METHOD_RE.test(first)) return undefined;
  const id = first.split(/\s+/)[0].replace(/^"(.*)"$/, '$1').toLowerCase().replace(/\.$/, '');
  return id && !id.includes('=') ? id : undefined;
}

/**
 * Whether a Received line, the topmost of a message, records Stalwart taking
 * the message in from outside, and names the host the given
 * Authentication-Results header was written by.
 */
function receivedByAuthservHost(received: string, results: string | undefined): boolean {
  if (SUBMISSION_PROTOCOL_RE.test(received)) return false;
  const host = stalwartReceivedHost(received);
  return host !== undefined && host === authservId(results);
}

/**
 * A header value with each comment, nested ones included, replaced by a
 * space. A bracket without its partner stays, with what follows it. One pass:
 * the line's length decides the cost, not how deep its comments nest.
 */
function withoutComments(value: string): string {
  const out: string[] = [];
  const opened: number[] = [];
  for (const ch of value) {
    if (ch === '(') {
      opened.push(out.length);
      out.push(ch);
    } else if (ch === ')' && opened.length > 0) {
      out.length = opened.pop() as number;
      out.push(' ');
    } else {
      out.push(ch);
    }
  }
  return out.join('');
}

/**
 * What a Received line says of itself, with its comments and its date left
 * out (a HELO name, a reverse DNS name or an ASN name in a comment can spell
 * anything): whether it has a `from` clause, which a server writes when it
 * takes a message in from another one (RFC 5321 4.4), and the host its `by`
 * clause names, lower case and without a trailing dot.
 */
function receivedClauses(value: string): { from: boolean; by?: string } {
  const end = value.lastIndexOf(';');
  const text = withoutComments(end >= 0 ? value.slice(0, end) : value);
  const by = /(?:^|\s)by\s+([^\s;]+)/i.exec(text)?.[1];
  return {
    from: /^\s*from\s/i.test(text),
    by: by ? by.toLowerCase().replace(/\.$/, '') : undefined,
  };
}

/**
 * Whether a Received line above a trusted server's Authentication-Results
 * was written after that server checked the message, on its way into this
 * mailbox: by the receiving Stalwart (`ownHost`, the one whose line is on
 * top), by a server in the trusted list, or as a handoff inside a server
 * that names no other server it came from (Gmail's own top lines read
 * `by 2002:a05:... with SMTP id ...`). Any server outside the list that
 * took the message in from another one writes a `from` clause with its own
 * name after `by`, and below it the sender may have written anything. An
 * authenticated submission never counts.
 */
function trustedHop(received: string, trusted: ReadonlySet<string>, ownHost: string | undefined): boolean {
  if (SUBMISSION_PROTOCOL_RE.test(received)) return false;
  const stalwart = stalwartReceivedHost(received);
  if (stalwart !== undefined && (stalwart === ownHost || trusted.has(stalwart))) return true;
  const { from, by } = receivedClauses(received);
  if (!from) return true;
  return by !== undefined && trusted.has(by);
}

/**
 * Whether a Received line records a server in the trusted list taking the
 * message in from another server: a `from` clause, a listed host after `by`,
 * and not an authenticated submission.
 */
function trustedReceipt(received: string, trusted: ReadonlySet<string>): boolean {
  if (SUBMISSION_PROTOCOL_RE.test(received)) return false;
  const { from, by } = receivedClauses(received);
  return from && by !== undefined && trusted.has(by);
}

/**
 * Whether results with these Received lines above them (in message order)
 * count: the receiving Stalwart's own, or those of a server in the trusted
 * list with only trusted hops (trustedHop) above them. With no Received line
 * above, as in a mailbox of a server that prepends its results above its
 * own Received line (GMX, a Postfix milter) read through legacy-proxy, the
 * results of a listed server count when `receipt`, the Received line right
 * below them, is a listed server taking the message in (trustedReceipt).
 */
function resultsOnReceipt(above: readonly string[], results: string, trusted: readonly string[], receipt?: string): boolean {
  const id = authservId(results);
  const list = new Set(trusted);
  if (above.length === 0) {
    return id !== undefined && list.has(id) && receipt !== undefined && trustedReceipt(receipt, list);
  }
  if (above.every((line) => receivedByAuthservHost(line, results))) return true;
  if (id === undefined || !list.has(id)) return false;
  const ownHost = stalwartReceivedHost(above[0]);
  return above.every((line) => trustedHop(line, list, ownHost));
}

/**
 * Whether the topmost Authentication-Results header was written by the
 * server that received the message into this mailbox. RFC 8601 (sections 5
 * and 7.1) lets a reader act only on results from an authserv-id it
 * trusts: anyone can write this header into a message, the sender's own
 * servers do on internal hops, and a mailbox filled over IMAP or from a
 * relay that writes none holds only such headers. Without a configured
 * list, the one id this client can trust is the receiving Stalwart's, which
 * writes its Received line on top of the message and its
 * Authentication-Results right below it, both with its hostname. So: every
 * Received line above the topmost Authentication-Results must be Stalwart's
 * for one and the same host (a Sieve redirect adds a second one), not an
 * authenticated submission, and the header's authserv-id must be that host.
 * Mail another server took in has that server's Received line on top, which
 * the sender can't put anything above. Takes the headers in message order.
 *
 * The admin can trust more servers (TRUSTED_AUTHSERV_IDS,
 * lib/trusted-authserv.ts): another JMAP server, a mailbox behind
 * legacy-proxy, a filtering gateway that relays to Stalwart. Their results
 * count when they are the topmost Authentication-Results, the authserv-id
 * is in the list and every Received line above them is a trusted hop
 * (trustedHop): a header with a listed name below a server outside the list
 * may be the sender's own. A gateway's results are only topmost when
 * Stalwart writes none of its own for what the gateway relays. A listed
 * server that writes its results above its own Received line leaves
 * nothing above them: then the line right below must be a listed server
 * taking the message in from another (GMX writes `gmx.net` results above
 * `by mx-ha.gmx.net`, so both go in the list). The sender can't put a
 * header above the first server's Received line. Whoever can (IMAP APPEND,
 * a mail import by another client, a signed-in user of the same server)
 * can as well write a Received line above it that passes trustedHop, so
 * this lets no forgery through that the rule above would stop.
 *
 * This only catches a forged header on its own. Stalwart keeps both headers when a signed-in user writes them into a mail they
 * submit over JMAP, and adds nothing above them, so a forged Received line
 * followed by a forged "dkim=pass" arrives exactly like mail from outside.
 * Only the server can tell them apart.
 */
export function authenticationResultsOnReceipt(
  headers: readonly { name: string; value: string }[],
  trusted: readonly string[] = trustedAuthservIds(),
): boolean {
  const index = headers.findIndex((header) => header.name.toLowerCase() === 'authentication-results');
  if (index < 0) return false;
  const above = headers.slice(0, index)
    .filter((header) => header.name.toLowerCase() === 'received')
    .map((header) => header.value);
  const receipt = headers.slice(index + 1).find((header) => header.name.toLowerCase() === 'received')?.value;
  return resultsOnReceipt(above, headers[index].value, trusted, receipt);
}

/**
 * Whether a Received line records the receiving server itself taking the
 * message in from outside: Stalwart's own SMTP/LMTP receipt line, or a server
 * in the trusted list (TRUSTED_AUTHSERV_IDS), never an authenticated
 * submission.
 */
function receivingServerReceipt(received: string, trusted: ReadonlySet<string>): boolean {
  if (SUBMISSION_PROTOCOL_RE.test(received)) return false;
  return stalwartReceivedHost(received) !== undefined || trustedReceipt(received, trusted);
}

/**
 * Whether the header at `index` belongs to the block Stalwart's SMTP DATA
 * handler writes below its own Received line. The order there is fixed:
 * Received, Authentication-Results, Received-SPF, X-Spam-Result, X-Spam-AI
 * (only when the AI classifier ran), X-Spam-Score, then Return-Path and the
 * message as the sender wrote it. The sender's own headers start in the same
 * stretch, above the next hop's Received line, so the stretch alone proves
 * nothing. What does:
 *
 * - The block follows Received with nothing else in between, and a sender's
 *   header only comes after all of it. An X-Spam-AI below X-Spam-Score is the
 *   sender's, also when the classifier didn't run.
 * - X-Spam-Status stands above Received, where a sender can't write. Stalwart
 *   adds it on delivery only while its spam filter is on; without the filter
 *   a complete block may be the sender's.
 *
 * Left open: a server that has the filter on but skips it for some senders,
 * and adds no Return-Path, passes on a block those senders wrote. And a
 * signed-in user of the same server can write the whole top of a message, as
 * with authenticationResultsOnReceipt.
 */
function inStalwartSpamBlock(headers: readonly { name: string; value: string }[], receivedIndex: number, index: number): boolean {
  const receipt = headers[receivedIndex].value;
  if (SUBMISSION_PROTOCOL_RE.test(receipt) || stalwartReceivedHost(receipt) === undefined) return false;
  const nameAt = (at: number) => headers[at]?.name?.toLowerCase();
  const above = headers.slice(0, receivedIndex).map((header) => header?.name?.toLowerCase());
  if (!above.includes('x-spam-status') || above.includes('x-spam-result')) return false;
  let at = receivedIndex + 1;
  if (nameAt(at) === 'authentication-results') {
    if (!receivedByAuthservHost(receipt, headers[at].value)) return false;
    at++;
  }
  if (nameAt(at) === 'received-spf') at++;
  const first = at;
  if (nameAt(at) !== 'x-spam-result') return false;
  at++;
  if (nameAt(at) === 'x-spam-ai') at++;
  return nameAt(at) === 'x-spam-score' && index >= first && index <= at;
}

/**
 * The value of the topmost `headerName` header when the receiving server wrote
 * it on delivery, or undefined (#2144). Unlike Authentication-Results, spam
 * headers carry no server hostname, so only their position separates them from
 * headers the sender added: the topmost occurrence must sit above the
 * message's topmost Received line, and that Received line must be the
 * receiving server's own receipt from outside (Stalwart or a server in
 * TRUSTED_AUTHSERV_IDS, not an authenticated submission), or in the block
 * Stalwart writes right below that line, when the admin lets that block count
 * (inStalwartSpamBlock, #2260). Takes the headers in message order.
 */
export function spamHeaderOnReceipt(
  headers: readonly { name: string; value: string }[],
  headerName: string,
  trusted: readonly string[] = trustedAuthservIds(),
  blockCounts: boolean = stalwartSpamHeaders(),
): string | undefined {
  const target = headerName.toLowerCase();
  const index = headers.findIndex((header) => header?.name?.toLowerCase() === target);
  if (index < 0) return undefined;
  const receivedIndex = headers.findIndex((header) => header?.name?.toLowerCase() === 'received');
  const receipt = headers[receivedIndex]?.value;
  if (!receipt) return undefined;
  const written = index < receivedIndex
    ? receivingServerReceipt(receipt, new Set(trusted))
    : blockCounts && inStalwartSpamBlock(headers, receivedIndex, index);
  return written ? headers[index].value || undefined : undefined;
}

/**
 * The same check for a list row, which gets each header's instances apart
 * (`header:Received:all`, `header:Authentication-Results:all`, both in
 * message order) and so can't see which comes first: the topmost Received
 * line must be the receiving Stalwart's, for the host the topmost
 * Authentication-Results header names, or a trusted hop (trustedHop) when
 * that header's authserv-id is in the trusted list (for a listed server
 * that writes its results above its own line, that line is the topmost
 * Received). A forged header that
 * passes this can only take a warning off the row, which a header the check
 * turns down does too.
 */
export function topAuthenticationResultsOnReceipt(
  received: readonly string[],
  results: readonly string[],
  trusted: readonly string[] = trustedAuthservIds(),
): boolean {
  return received.length > 0 && results.length > 0 && resultsOnReceipt(received.slice(0, 1), results[0], trusted);
}

/**
 * The keyword the mail import sets on every message it puts into the
 * mailbox from a file (lib/mail-import). The server stores such a message
 * as the file has it, Received and Authentication-Results lines included,
 * and never checked it itself.
 */
export const IMPORTED_KEYWORD = '$imported';

/** Whether the message came into the mailbox from an imported file (IMPORTED_KEYWORD). */
export function isImportedMessage(email: { keywords?: Record<string, boolean> | null } | undefined): boolean {
  return email?.keywords?.[IMPORTED_KEYWORD] === true;
}

/** The headers of a message when they are the list in message order (as Email/get returns `headers`). */
function headersInOrder(headers: unknown): { name: string; value: string }[] | undefined {
  if (!Array.isArray(headers)) return undefined;
  return headers.every((header) => typeof header?.name === 'string' && typeof header?.value === 'string')
    ? headers as { name: string; value: string }[]
    : undefined;
}

/**
 * What the message itself shows about its results: true or false from the
 * flag the full fetch sets (authenticationResultsOnReceipt), else from the
 * headers in message order when it carries them (a conversation's messages
 * do), else undefined: nothing to go by (a list row, a search result).
 */
export function authenticationResultsEvidence(
  email: { authenticationResultsOnReceipt?: unknown; headers?: unknown } | undefined,
): boolean | undefined {
  if (!email) return undefined;
  if (email.authenticationResultsOnReceipt !== undefined) return email.authenticationResultsOnReceipt === true;
  const headers = headersInOrder(email.headers);
  return headers ? authenticationResultsOnReceipt(headers) : undefined;
}

/**
 * Whether a pass in the message's Authentication-Results may earn it
 * anything. Only on evidence that the results were written on receipt
 * (authenticationResultsEvidence): without it the answer is no, and it is
 * always no for a message from an imported file, whose headers this server
 * never wrote. The sender logo, the invitation trust and the booking cards
 * all ask this.
 */
export function authenticationResultsUsable(
  email: {
    authenticationResultsOnReceipt?: boolean;
    keywords?: Record<string, boolean> | null;
    headers?: unknown;
  } | undefined,
): boolean {
  if (!email || isImportedMessage(email)) return false;
  return authenticationResultsEvidence(email) === true;
}

/** Lines with other characters aren't read: plain ASCII without quotes and backslashes. */
const PLAIN_RE = /^[\t\r\n !#-[\]-~]*$/;
/**
 * How a Received line ends without its comments and date: `with <protocol>`,
 * then `id <id>` and one recipient, Exim's TLS cipher before them. Cyrus and
 * hMailServer write no id.
 */
const receivedEnd = (protocol: string) =>
  new RegExp(`\\swith\\s+${protocol}(?:\\s+tls\\s+[\\w-]+)?(?:\\s+id\\s+[\\w.+/=-]+(?:\\s+for\\s+(?:<[^\\s<>]+>|[^\\s<>]+))?)?\\s*$`, 'i');
/** Taken from a signed-in user (RFC 3848). */
const SIGNED_IN_RE = receivedEnd('(?:E|UTF8)SMTPS?A');
/** Handed from a server's SMTP part to its mailboxes. */
const LMTP_RE = receivedEnd('(?:UTF8)?LMTPS?A?');
/** Taken without a sign-in. */
const NOT_SIGNED_IN_RE = receivedEnd('(?:E|UTF8)?SMTPS?');
/**
 * The address the server noted for the other side is a loopback one:
 * `from <name> (<host> [127.0.0.1])` of Postfix, `([127.0.0.1])` of amavis,
 * `([127.0.0.1] helo=<name>)` of Exim. What the other side says of itself
 * (`HELO <name>` of qmail, `ident=<name>`) counts for nothing in that place.
 * Read up to the last `by`, where no other address may stand.
 */
const FROM_LOOPBACK_RE = /^\s*from\s+[^\s()]+\s+\((?!HELO\s|EHLO\s)(?:[^\s()[\]=]+\s+)?\[(?:IPv6:)?(?:(?:::ffff:)?127(?:\.\d{1,3}){3}|::1)\][^()[\]]*\)[^[\]]*$/i;
const beforeLastBy = (line: string) => line.split(/\sby\s/).slice(0, -1).join(' by ');
/** Postfix taking a message from a program on its own machine, as a filter run over a pipe hands it back. */
const FROM_PROGRAM_RE = /^\s*by\s+[^\s()]+\s+\([^(),]+, from userid \d+\)\s+id\s+\w+\s*$/i;
/** Exchange's own line, for a hop between its services or servers and for what it takes in. */
const EXCHANGE_RE = /\sby\s+\S+\s+with\s+(?:Microsoft SMTP Server|mapi)\s+id\s+\d+(?:\.\d+){3}(?:\s+via\s+(?:Mailbox|Frontend)\s+Transport)?\s*$/i;

/** A Received line without its date. */
function withoutDate(line: string): string {
  const date = line.lastIndexOf(';');
  return date >= 0 ? line.slice(0, date) : line;
}

/**
 * Whether a message's Received lines, topmost first, show that a signed-in
 * user handed it in on the server that keeps this mailbox. A server that
 * takes a message in from another one always writes such a line (RFC 5321
 * 4.4), so what counts is what is there, not which server it is:
 *
 * - No line at all: Stalwart writes none for what its own users send, over
 *   JMAP or SMTP submission, nor for the invitations it sends itself.
 * - One line, which says the user was signed in (`with ESMTPSA`): Postfix and
 *   Exim, and Stalwart when the admin turns the line on for submissions.
 * - Above that line, the hops the server made to itself: the handover to the
 *   mailbox (`with LMTP`, Dovecot), and a spam or virus filter on the same
 *   machine (amavis, SpamAssassin over a pipe), told by the loopback address
 *   the server noted. Stalwart's own LMTP line, for what a Sieve script
 *   passes on, can also stand alone.
 *
 * Any further line means the message came over another server. A name the
 * sending side gave for itself decides nothing.
 */
export function handedInBySignedInUser(received: readonly string[]): boolean {
  if (!received.every((line) => PLAIN_RE.test(line))) return false;
  const lines = received.map(withoutDate);
  const ownHop = (line: string) => {
    const end = withoutComments(line);
    return LMTP_RE.test(end) || (NOT_SIGNED_IN_RE.test(end) && FROM_LOOPBACK_RE.test(beforeLastBy(line))) || FROM_PROGRAM_RE.test(line);
  };
  const first = lines.findIndex((line) => !ownHop(line));
  if (first < 0) return received.every((line) => LMTP_RE.test(withoutComments(withoutDate(line))) && stalwartReceivedHost(line) !== undefined);
  return first === lines.length - 1 && SIGNED_IN_RE.test(withoutComments(lines[first]));
}

/**
 * Whether Exchange took the message from someone signed in to it. It writes
 * so into X-MS-Exchange-Organization-AuthAs and removes such headers from
 * what arrives from outside (Microsoft: "Header firewall"), so the header
 * counts where Exchange took the message in: every Received line has to be
 * its own. A gateway in front leaves a line of another kind, and Exchange can
 * be set to take that gateway's mail for internal ("Externally secured"),
 * which it notes as mechanism 10.
 */
function handedInOnExchange(received: readonly string[], authAs: readonly string[], mechanism: readonly string[]): boolean {
  return received.length > 0 && received.every((line) => PLAIN_RE.test(line)) && authAs.length > 0
    && !mechanism.some((value) => value.trim() === '10')
    && authAs.every((value) => value.trim().toLowerCase() === 'internal')
    && received.every((line) => EXCHANGE_RE.test(withoutComments(withoutDate(line))));
}

/**
 * Whether the message was handed in on the user's own server rather than
 * received from another one: it carries no results header, and its headers
 * show it (handedInBySignedInUser, handedInOnExchange), or the list fetch
 * noted it. With neither to go by the answer is no, and it is always
 * no for a message from an imported file. Invitations, sender logos and
 * classification labels of the organisation's own domains go by this.
 */
export function isHandedInHere(
  email: {
    authenticationResults?: AuthenticationResults;
    authenticationResultsIgnored?: boolean;
    handedInHere?: boolean;
    keywords?: Record<string, boolean> | null;
    headers?: unknown;
  } | undefined,
): boolean {
  if (!email || email.authenticationResults || email.authenticationResultsIgnored || isImportedMessage(email)) return false;
  if (email.handedInHere !== undefined) return email.handedInHere;
  const ordered = headersInOrder(email.headers);
  const headers = email.headers as HeaderRecord;
  if (ordered ? ordered.length === 0 : !headers || Object.keys(headers).length === 0) return false;
  const values = (name: string) => ordered
    ? ordered.filter((header) => header.name.toLowerCase() === name.toLowerCase()).map((header) => header.value)
    : headerValues(headers, name);
  const received = values('Received');
  return handedInBySignedInUser(received) || handedInOnExchange(
    received, values('X-MS-Exchange-Organization-AuthAs'), values('X-MS-Exchange-Organization-AuthMechanism'),
  );
}

/**
 * The From domain whose BIMI logo this message may show, or undefined. BIMI
 * needs a DMARC pass for the very domain in From: an aligned SPF or DKIM
 * pass without a DMARC verdict isn't enough, and neither is a pass that the
 * receiving server recorded for another header.from, or one in a header that
 * was not written on receipt (authenticationResultsUsable). Whether the
 * domain enforces DMARC and publishes a logo is /api/bimi's to find out.
 *
 * Mail a signed-in user handed in to the same server never gets a DMARC
 * verdict: Stalwart writes Authentication-Results only on what arrives from
 * outside. It does not compare the From header of a submission with the
 * user's addresses, so a user of the same server can write any From. A
 * message handed in here (isHandedInHere) still counts when its From domain
 * is one of `internalDomains`, the organisation's own (lib/external-mail.ts
 * internalDomains, in ASCII form; a domain covers its subdomains). The same
 * domain's mail from outside carries the header and still needs the pass,
 * and so does one whose headers were all left out as not this server's
 * (authenticationResultsIgnored). A message from an imported file was not
 * handed in here and earns nothing.
 */
export function brandIndicatorDomain(
  email: {
    from?: { email?: string | null }[] | null;
    authenticationResults?: AuthenticationResults;
    authenticationResultsOnReceipt?: boolean;
    authenticationResultsIgnored?: boolean;
    handedInHere?: boolean;
    keywords?: Record<string, boolean> | null;
    headers?: unknown;
  } | undefined,
  internalDomains: readonly string[] = [],
): string | undefined {
  const auth = email?.authenticationResults;
  const fromEmail = email?.from?.[0]?.email ?? undefined;
  if (!fromEmail) return undefined;
  const domain = domainOf(fromEmail);
  if (!domain) return undefined;
  if (isImportedMessage(email)) return undefined;
  if (!auth) {
    if (!isHandedInHere(email)) return undefined;
    const ascii = toAsciiDomain(domain) ?? domain;
    return internalDomains.some((entry) => ascii === entry || ascii.endsWith(`.${entry}`)) ? domain : undefined;
  }
  if (!authenticationResultsUsable(email)) return undefined;
  if (auth.dmarc?.result !== 'pass' || isAuthenticationSpoofed(auth)) return undefined;
  const checked = auth.dmarc.domain ? domainOf(`@${auth.dmarc.domain}`) : domain;
  return checked === domain ? domain : undefined;
}

interface ResInfo {
  method: string;
  result: string;
  props: Record<string, string>;
}

/**
 * Split one Authentication-Results header into its `;`-separated parts
 * (RFC 8601), dropping comments. A `;` inside a quoted string or a comment
 * does not split: both can carry sender-chosen text such as the envelope
 * address.
 */
function splitResinfo(header: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < header.length; i++) {
    const c = header[i];
    if (c === '\\' && (quoted || depth > 0)) {
      if (depth === 0) current += c + (header[i + 1] ?? '');
      i++;
      continue;
    }
    if (quoted) {
      current += c;
      if (c === '"') quoted = false;
      continue;
    }
    if (c === '(') {
      depth++;
      continue;
    }
    if (depth > 0) {
      if (c === ')' && --depth === 0) current += ' ';
      continue;
    }
    if (c === '"') quoted = true;
    if (c === ';') {
      parts.push(current);
      current = '';
      continue;
    }
    current += c;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}

const METHOD_RE = /^([a-z0-9][a-z0-9_-]*)(?:\/\d+)?\s*=\s*([a-z]+)(?=\s|$)/i;
const PROP_RE = /\s*([^\s=]+)\s*=\s*("(?:[^"\\]|\\.)*"|\S*)/y;

/**
 * Read one resinfo: the method must open the part, so a `dmarc=pass` that
 * appears inside a property value (say an envelope local part in
 * `smtp.mailfrom=`) is never taken for a result.
 */
function parseResinfo(part: string): ResInfo | null {
  const match = METHOD_RE.exec(part);
  if (!match) return null;
  const props: Record<string, string> = {};
  const rest = part.slice(match[0].length);
  PROP_RE.lastIndex = 0;
  let prop: RegExpExecArray | null;
  while ((prop = PROP_RE.exec(rest)) !== null && prop[0].length > 0) {
    const key = prop[1].toLowerCase();
    let value = prop[2];
    if (value.startsWith('"')) value = value.slice(1, -1).replace(/\\(.)/g, '$1');
    if (!(key in props)) props[key] = value;
  }
  return { method: match[1].toLowerCase(), result: match[2].toLowerCase(), props };
}

function parseResinfos(header: string): ResInfo[] {
  return splitResinfo(header)
    .map(parseResinfo)
    .filter((info): info is ResInfo => info !== null);
}

const DMARC_SEVERITY: Record<string, number> = {
  fail: 3,
  permerror: 2,
  temperror: 2,
  none: 1,
  pass: 0,
};

function identityDomain(identity: string | undefined): string | undefined {
  const at = identity?.lastIndexOf('@') ?? -1;
  return identity && at >= 0 && at < identity.length - 1 ? identity.slice(at + 1) : undefined;
}

/**
 * Parse Authentication-Results headers into SPF, DKIM, DMARC results.
 *
 * Pass the headers in message order. The topmost one is the receiving
 * server's own; anything below it may have been written by the sender, so
 * DKIM, DMARC and iprev come from the topmost header only, and the others
 * can only escalate SPF to a failure, never supply a pass.
 */
export function parseAuthenticationResults(headers: string | readonly string[]): AuthenticationResults {
  const results: AuthenticationResults = {};
  const list = typeof headers === 'string' ? [headers] : headers;
  const perHeader = list.map(parseResinfos);
  const own = perHeader[0] ?? [];
  const foreign = perHeader.slice(1).flat();

  type DkimResult = 'pass' | 'fail' | 'policy' | 'neutral' | 'temperror' | 'permerror';
  type DmarcResult = 'pass' | 'fail' | 'none';
  type DmarcPolicy = 'reject' | 'quarantine' | 'none';

  // Parse SPF. A single Authentication-Results header can carry more than one
  // SPF result when the server evaluates multiple identities (HELO and MAIL
  // FROM). Collect them all so a hard fail on any identity isn't softened to
  // an ambiguous state recorded for another one.
  const severity = (r: string) => SPF_SEVERITY[r as SpfResult] ?? -1;
  const isFailure = (r: string) => severity(r) >= SPF_SEVERITY.temperror;
  const toSpfEntry = (info: ResInfo): SpfEntry => {
    const identity = info.props['smtp.mailfrom'] !== undefined
      ? 'mailfrom'
      : info.props['smtp.helo'] !== undefined ? 'helo' : undefined;
    return {
      result: info.result as SpfResult,
      identity: identity as SpfEntry['identity'],
      domain: identity ? info.props[`smtp.${identity}`] || undefined : undefined,
    };
  };
  const spfResults: SpfEntry[] = [
    ...own.filter((info) => info.method === 'spf').map(toSpfEntry),
    ...foreign.filter((info) => info.method === 'spf').map(toSpfEntry).filter((e) => isFailure(e.result)),
  ];
  if (spfResults.length > 0) {
    // MAIL FROM is the primary SPF identity. Another identity (HELO) may only
    // escalate the headline to a genuine failure state — a HELO `none` or
    // `neutral` must not downgrade a MAIL FROM `pass`, since most senders
    // publish no SPF record for their EHLO hostname.
    let primary =
      spfResults.find((e) => e.identity === 'mailfrom') ?? spfResults[0];
    for (const cur of spfResults) {
      if (isFailure(cur.result) && severity(cur.result) > severity(primary.result)) {
        primary = cur;
      }
    }
    results.spf = {
      result: primary.result,
      domain: primary.domain,
      // A lone HELO check is kept with its identity: it is no result for the envelope.
      ...(spfResults.length > 1 || primary.identity === 'helo' ? { all: spfResults } : {}),
    };
  }

  // A message can carry several signatures (the author's domain and the
  // sending service's). The first one stays the headline; keep them all so
  // a pass further down still counts.
  const dkimResults = own
    .filter((info) => info.method === 'dkim')
    .map((info) => ({
      result: info.result as DkimResult,
      // Some receivers name the signature only by its identity (`header.i`,
      // `@domain` or `user@domain`, RFC 8601 2.7.1); its domain is the signer's.
      domain: info.props['header.d'] ?? identityDomain(info.props['header.i']),
      selector: info.props['header.s'],
    }));
  if (dkimResults.length > 0) {
    results.dkim = {
      ...dkimResults[0],
      ...(dkimResults.length > 1 ? { all: dkimResults } : {}),
    };
  }

  // One DMARC verdict per message; should a header carry several, the most
  // severe stands.
  const dmarc = own
    .filter((info) => info.method === 'dmarc')
    .reduce<ResInfo | undefined>(
      (worst, info) => (!worst || (DMARC_SEVERITY[info.result] ?? -1) > (DMARC_SEVERITY[worst.result] ?? -1) ? info : worst),
      undefined,
    );
  if (dmarc) {
    results.dmarc = {
      result: dmarc.result as DmarcResult,
      domain: dmarc.props['header.from'],
      policy: dmarc.props['policy.dmarc'] as DmarcPolicy | undefined,
    };
  }

  const iprev = own.find((info) => info.method === 'iprev');
  if (iprev) {
    results.iprev = {
      result: iprev.result as 'pass' | 'fail',
      ip: iprev.props['policy.iprev'],
    };
  }

  return results;
}

/**
 * Parse spam score from X-Spam-Result or X-Spam-Status headers
 */
export function parseSpamScore(header: string): { score: number; status: string } | null {
  // Try X-Spam-Status format: "No, score=-0.25"
  // And try X-Spam-Score format (Stalwart): "ham, score=-0.25"
  const statusMatch = header.match(/^(Yes|No|spam|ham),?\s+score=([-\d.]+)/i);
  if (statusMatch) {
    return {
      status: statusMatch[1].toLowerCase(),
      score: parseFloat(statusMatch[2])
    };
  }

  // Try to extract just the score
  const scoreMatch = header.match(/score[=:]?\s*([-\d.]+)/i);
  if (scoreMatch) {
    const score = parseFloat(scoreMatch[1]);
    return {
      score,
      status: score > 5 ? 'spam' : 'ham'
    };
  }

  return null;
}

/**
 * Get security status color and icon based on result
 */
export function getSecurityStatus(result?: string): {
  color: string;
  icon: 'check' | 'x' | 'alert' | 'minus';
} {
  switch (result) {
    case 'pass':
      return {
        color: 'text-green-700 dark:text-green-400',
        icon: 'check'
      };
    case 'fail':
    case 'permerror':
      return {
        color: 'text-red-700 dark:text-red-400',
        icon: 'x'
      };
    case 'softfail':
    case 'neutral':
    case 'temperror':
      return {
        color: 'text-warning',
        icon: 'alert'
      };
    default:
      return {
        color: 'text-gray-700 dark:text-gray-400',
        icon: 'minus'
      };
  }
}

/**
 * Parse X-Spam-LLM header to extract AI verdict and explanation
 */
export function parseSpamLLM(header: string): { verdict: string; explanation: string } | null {
  // Format: "LEGITIMATE (explanation)" or "SPAM (explanation)"
  // Trim the header first to remove any leading/trailing whitespace
  const trimmed = header.trim();
  const match = trimmed.match(/^(LEGITIMATE|SPAM|SUSPICIOUS)\s*\((.+)\)\s*$/i);

  if (match) {
    return {
      verdict: match[1].toUpperCase(),
      explanation: match[2].trim()
    };
  }
  return null;
}

/**
 * Parse X-Spam-AI, the AI verdict header of current Stalwart releases, into the
 * same verdict and explanation as X-Spam-LLM. Format:
 * "phishing; p=0.93; confidence=0.88; model=qwen3-8b; tier=1", optionally with
 * reason="..." at the end. The verdict is the category ("Unsolicited sales");
 * the explanation is the reason, or empty. A failed lookup
 * ('error; tier=1; error="..."') gives no verdict.
 */
export function parseSpamAI(header: string): { verdict: string; explanation: string } | null {
  const parts = header.replace(/\r?\n/g, '').split(';').map((part) => part.trim());
  const category = (parts[0] ?? '').toLowerCase();
  if (!/^[\w.:/@+-]+$/.test(category) || category === 'error') return null;
  const reason = parts.find((part) => /^reason=/i.test(part));
  const words = category.replace(/_/g, ' ');
  return {
    verdict: words.charAt(0).toUpperCase() + words.slice(1),
    explanation: reason ? reason.slice(7).replace(/^"|"$/g, '').replace(/\s+/g, ' ').trim() : '',
  };
}

const AI_VERDICTS_OK = new Set(['LEGITIMATE', 'TRANSACTIONAL', 'NEWSLETTER']);
const AI_VERDICTS_SPAM = new Set(['SPAM', 'PHISHING', 'MALWARE', 'BULK SPAM']);

/**
 * How to colour an AI verdict: X-Spam-LLM's LEGITIMATE / SPAM / SUSPICIOUS,
 * and the default categories of X-Spam-AI. Anything else is a warning.
 */
export function spamVerdictTone(verdict: string): 'ok' | 'spam' | 'warning' {
  const key = verdict.toUpperCase();
  if (AI_VERDICTS_OK.has(key)) return 'ok';
  if (AI_VERDICTS_SPAM.has(key)) return 'spam';
  return 'warning';
}

/**
 * Extract list headers (List-Unsubscribe, List-Id, etc.)
 */
interface ListHeaders {
  listId?: string;
  listUnsubscribe?: {
    http?: string;
    mailto?: string;
    preferred?: 'http' | 'mailto';
  };
  listHelp?: string;
  listPost?: string;
}

export function extractListHeaders(headers: Record<string, string | string[]>): ListHeaders {
  const result: ListHeaders = {};

  const firstHeader = (name: string) => firstHeaderValue(headers, name);

  const listId = firstHeader('list-id');
  if (listId) result.listId = listId;

  const unsub = firstHeader('list-unsubscribe');
  if (unsub) {
    const parsed = parseUnsubscribeUrls(unsub);
    // Opening an RFC 8058 endpoint issues a GET, which some senders reject.
    // Prefer the existing confirmed email flow when the sender offers both.
    if (
      parsed.http?.startsWith('https://') &&
      parsed.mailto &&
      firstHeader('list-unsubscribe-post')?.trim() === 'List-Unsubscribe=One-Click' &&
      parseUnsubscribeMailto(parsed.mailto)
    ) {
      parsed.preferred = 'mailto';
    }
    if (parsed.preferred) {
      result.listUnsubscribe = parsed;
    }
  }

  const listHelp = firstHeader('list-help');
  if (listHelp) result.listHelp = listHelp;

  const listPost = firstHeader('list-post');
  if (listPost) result.listPost = listPost;

  return result;
}