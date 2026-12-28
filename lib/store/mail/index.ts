import type { StoreArea } from '../area';
import { applyAttachmentScope, attachmentSyncer } from './attachments';
import { MAIL_CALLS } from './calls';
import { MAIL_METHODS } from './methods';
import { renewSubjectSort } from './records';
import { MAIL_MIGRATIONS } from './schema';
import { applyMailScope, forgetMail, mailUsage } from './scope';
import { SEARCH_MIGRATIONS } from './search-schema';
import { identitySyncer, mailSyncer, quotaSyncer } from './sync';

export const mailArea: StoreArea = {
  name: 'mail',
  migrations: [...MAIL_MIGRATIONS, ...SEARCH_MIGRATIONS],
  methods: MAIL_METHODS,
  syncers: [mailSyncer, identitySyncer, quotaSyncer, attachmentSyncer],
  calls: MAIL_CALLS,
  applyScope: applyMailScope,
  forgetAccount: forgetMail,
  usage: mailUsage,
  keptBytes: (ctx) => Number(ctx.db.get<{ n: number | null }>('SELECT SUM(size) AS n FROM blob')?.n ?? 0),
  scopeChanged: (ctx) => {
    renewSubjectSort(ctx.db);
    applyAttachmentScope(ctx);
  },
};
