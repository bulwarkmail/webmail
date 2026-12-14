import type { SieveScript, SieveCapabilities } from '@/lib/jmap/core/sieve';
import type { FilterRule } from '@/lib/jmap/sieve-types';
import { generateScript } from '@/lib/sieve/generator';

export function createDemoSieveCapabilities(): SieveCapabilities {
  return {
    implementation: 'Demo Sieve Engine',
    maxSizeScript: 65536,
    sieveExtensions: ['fileinto', 'reject', 'vacation', 'imap4flags', 'comparator-i;ascii-casemap', 'body', 'envelope', 'mailbox', 'variables'],
    notificationMethods: [],
    externalLists: [],
  };
}

export function createDemoSieveScripts(): SieveScript[] {
  return [
    {
      id: 'demo-sieve-1',
      name: 'Inbox rules',
      blobId: 'demo-sieve-blob-1',
      isActive: true,
    },
  ];
}

// The rules match the folders and the mail in the fixtures, so the filter
// page shows something coherent. Four are Bulwark's own, as a person makes
// them here: three with a name, one without, which carries its own sentence.
// The fifth was written by hand in another client, so the page also shows a
// rule it leaves alone.
const DEMO_RULES: FilterRule[] = [
  {
    id: 'demo-rule-receipts',
    name: 'Receipts and invoices',
    enabled: true,
    matchType: 'any',
    conditions: [
      { field: 'from', comparator: 'address_is', value: ['billing@hetzner.com', 'receipts@stripe.com', 'billing@github.com', 'support@porkbun.com'] },
      { field: 'subject', comparator: 'contains', value: ['receipt', 'invoice'] },
    ],
    actions: [{ type: 'move', value: 'Receipts' }],
    stopProcessing: true,
  },
  {
    id: 'demo-rule-travel',
    name: 'Travel confirmations',
    enabled: true,
    matchType: 'all',
    conditions: [{ field: 'from', comparator: 'domain_is', value: ['lufthansa.com', 'booking.com', 'bahn.de'] }],
    actions: [{ type: 'move', value: 'Travel' }],
    stopProcessing: true,
  },
  {
    id: 'demo-rule-alice',
    name: 'From alice.johnson@meridianlabs.example → Star message',
    enabled: true,
    matchType: 'all',
    conditions: [{ field: 'from', comparator: 'address_is', value: 'alice.johnson@meridianlabs.example' }],
    actions: [{ type: 'star' }],
    stopProcessing: false,
  },
  {
    id: 'demo-rule-beacon',
    name: 'Beacon mail gets its tag',
    enabled: true,
    matchType: 'all',
    conditions: [{ field: 'subject', comparator: 'contains', value: ['Beacon', 'BEA-'] }],
    actions: [{ type: 'add_label', value: 'beacon' }],
    stopProcessing: false,
  },
  {
    id: 'demo-rule-newsletters',
    name: 'Newsletters out of the inbox',
    enabled: true,
    matchType: 'all',
    conditions: [],
    actions: [],
    stopProcessing: false,
    origin: 'external',
    rawBlock: [
      '# Newsletters out of the inbox',
      'if exists "List-Unsubscribe" {',
      '  if address :domain :is "from" ["github.com", "linear.app"] { keep; stop; }',
      '  fileinto "Newsletters";',
      '  stop;',
      '}',
    ].join('\n'),
  },
];

// Sieve script content keyed by blobId, written the way Bulwark saves it.
export function createDemoSieveContent(): Record<string, string> {
  return {
    'demo-sieve-blob-1': generateScript(DEMO_RULES, undefined, {
      externalRequires: ['fileinto'],
      extensions: createDemoSieveCapabilities().sieveExtensions,
    }),
  };
}
