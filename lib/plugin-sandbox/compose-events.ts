/** Asks the mail page to reply to the open message (components/mail/mail-app.tsx). */
export const PLUGIN_REPLY_EVENT = 'bulwark:plugin-reply';

export interface PluginReplyRequest {
  emailId: string;
  text: string;
  all: boolean;
}
