/**
 * The sender of a template shared by a group mailbox. It is an address, not
 * an identity id: ids belong to the member reading the template, the mailbox
 * address is the same for everyone. Each member's composer resolves it
 * against their own identities when the template is used.
 */
export interface TemplateSender {
  /** `mailbox`: the shared mailbox itself; `static`: an address typed by the author. */
  mode: 'mailbox' | 'static';
  email: string;
}

export interface EmailTemplate {
  id: string;
  name: string;
  subject: string;
  body: string;
  isHTML?: boolean;
  category: string;
  defaultRecipients?: {
    to?: string[];
    cc?: string[];
    bcc?: string[];
  };
  identityId?: string;
  /** Set on a shared template; personal templates keep `identityId` instead. */
  sender?: TemplateSender;
  isFavorite: boolean;
  createdAt: string;
  updatedAt: string;
}

export const BUILT_IN_PLACEHOLDERS = [
  'recipient_name',
  'company',
  'date',
  'short_date',
  'day',
  'month',
  'year',
  'day_of_week',
  'sender_name',
] as const;
