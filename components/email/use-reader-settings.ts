"use client";

import { useSettingsStore } from "@/stores/settings-store";

/**
 * The settings the reader reads, one selector each: the reader renders
 * again only when one of these values changes, not on every change to the
 * settings store.
 */
export function useReaderSettings() {
  const quickReplyEnabled = useSettingsStore((state) => state.quickReplyEnabled);
  const externalContentPolicy = useSettingsStore((state) => state.externalContentPolicy);
  const messageSpacing = useSettingsStore((state) => state.messageSpacing);
  const plainTextFont = useSettingsStore((state) => state.plainTextFont);
  const mailAttachmentAction = useSettingsStore((state) => state.mailAttachmentAction);
  const addTrustedSender = useSettingsStore((state) => state.addTrustedSender);
  const isSenderTrusted = useSettingsStore((state) => state.isSenderTrusted);
  const trustedSendersAddressBook = useSettingsStore((state) => state.trustedSendersAddressBook);
  const toolbarPositionSetting = useSettingsStore((state) => state.toolbarPosition);
  const showToolbarLabelsSetting = useSettingsStore((state) => state.showToolbarLabels);
  const interfaceLayout = useSettingsStore((state) => state.interfaceLayout);
  const calendarInvitationParsingEnabled = useSettingsStore((state) => state.calendarInvitationParsingEnabled);
  const hideInlineImageAttachments = useSettingsStore((state) => state.hideInlineImageAttachments);
  const attachmentsBelowSetting = useSettingsStore((state) => state.attachmentsBelow);
  const attachmentActions = useSettingsStore((state) => state.attachmentActions);
  const showVerificationCodes = useSettingsStore((state) => state.showVerificationCodes);
  const timeFormat = useSettingsStore((state) => state.timeFormat);
  const simpleMode = useSettingsStore((state) => state.simpleMode);
  const mailViewMode = useSettingsStore((state) => state.mailViewMode);
  // Reading mask: dims the body except a band that follows pointer and caret.
  const readingMaskOn = useSettingsStore((state) => state.readingMask);
  const emailAlwaysLightMode = useSettingsStore((state) => state.emailAlwaysLightMode);
  return {
    quickReplyEnabled,
    externalContentPolicy,
    messageSpacing,
    plainTextFont,
    mailAttachmentAction,
    addTrustedSender,
    isSenderTrusted,
    trustedSendersAddressBook,
    toolbarPositionSetting,
    showToolbarLabelsSetting,
    interfaceLayout,
    calendarInvitationParsingEnabled,
    hideInlineImageAttachments,
    attachmentsBelowSetting,
    attachmentActions,
    showVerificationCodes,
    timeFormat,
    simpleMode,
    mailViewMode,
    readingMaskOn,
    emailAlwaysLightMode,
  };
}
