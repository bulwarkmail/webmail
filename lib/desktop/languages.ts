/**
 * What the shell's menus and spellcheck should speak. The interface language and
 * its translations of the menus come from the host, and each open composer adds the
 * language its text is in, so spelling is checked in what's being written.
 */

import { getDesktopBridge } from './bridge';
import { certificateLabels } from './certificate-labels';
import { printLabels } from './print-labels';
import { updateLabels } from './update-labels';

let ui = '';
let labels: Record<string, string> | undefined;
const composers = new Map<string, string>();

function push(): void {
  const shell = getDesktopBridge()?.shell;
  if (!shell?.setLanguages || !ui) return;
  shell.setLanguages({ ui, composer: [...new Set(composers.values())], labels });
}

export function setDesktopInterfaceLanguage(language: string, translated: Record<string, string>): void {
  ui = language;
  labels = translated;
  push();
}

/** With null, this composer has gone. */
export function noteComposerLanguage(key: string, language: string | null): void {
  if (language) {
    if (composers.get(key) === language) return;
    composers.set(key, language);
  } else if (!composers.delete(key)) {
    return;
  }
  push();
}

/**
 * The shell's text in the interface language, by its keys in src/main/strings.ts. The
 * shell fills in `{word}` and `{count}` itself when it shows them, so they go over as
 * they are. Without a value next-intl gives back the key, and that would be the label.
 */
export function shellLabels(t: (key: string, values?: Record<string, string>) => string): Record<string, string> {
  return {
    ...updateLabels(t),
    signInDone: t('desktop_browser_sign_in.page_done'),
    signInFailed: t('desktop_browser_sign_in.page_failed'),
    signInLinkUsed: t('desktop_browser_sign_in.page_link_used'),
    signInDeclined: t('desktop_browser_sign_in.page_declined'),
    signInPageTitle: t('desktop_browser_sign_in.page_title', { server: '{server}' }),
    signInPageIntro: t('desktop_browser_sign_in.page_intro', { server: '{server}' }),
    signInUsername: t('desktop_browser_sign_in.page_username'),
    signInPassword: t('desktop_browser_sign_in.page_password'),
    signInCode: t('desktop_browser_sign_in.page_code'),
    signInSubmit: t('desktop_browser_sign_in.page_submit'),
    signInWrongPassword: t('desktop_browser_sign_in.page_wrong_password'),
    signInCodeNeeded: t('desktop_browser_sign_in.page_code_needed'),
    signInNoAnswer: t('desktop_browser_sign_in.page_no_answer'),
    ...certificateLabels(t),
    ...printLabels(t),
    editCancel: t('desktopEdit.cancel'),
    editDiscardTitle: t('desktopEdit.discard_title', { name: '{name}' }),
    editDiscardDetail: t('desktopEdit.discard_detail'),
    editDiscardConfirm: t('desktopEdit.discard_confirm'),
    editClearTitle: t('desktopEdit.clear_title'),
    editClearConfirm: t('desktopEdit.clear_confirm'),
    editSignOutTitle: t('desktopEdit.signout_title'),
    editSignOutConfirm: t('desktopEdit.signout_confirm'),
    editSignOutChanged: t('desktopEdit.signout_changed', { names: '{names}' }),
    editSignOutHeld: t('desktopEdit.signout_held', { names: '{names}' }),
    editOutsideNote: t('desktopEdit.outside_note'),
    menuFile: t('desktopUi.menu.file'),
    menuEdit: t('desktopUi.menu.edit'),
    menuView: t('desktopUi.menu.view'),
    menuMessage: t('desktopUi.menu.message'),
    menuGo: t('desktopUi.menu.go'),
    menuWindow: t('desktopUi.menu.window'),
    menuHelp: t('desktopUi.menu.help'),
    menuNewMessage: t('email_composer.new_message'),
    menuQuickCompose: t('desktopQuickCompose.menu'),
    menuNewWindow: t('desktopUi.menu.new_window'),
    menuPrint: t('desktopUi.menu.print'),
    menuSavePdf: t('desktopUi.menu.save_pdf'),
    menuOpen: t('desktopSaveOpen.menu_open'),
    menuOpenFilter: t('desktopSaveOpen.open_filter'),
    menuSaveAs: t('desktopSaveOpen.menu_save_as'),
    menuSaveAsFilter: t('desktopSaveOpen.save_filter'),
    menuSaveAsFolderTitle: t('desktopSaveOpen.folder_title'),
    menuSaveAsFolderButton: t('desktopSaveOpen.folder_button'),
    menuSwitchMode: t('desktopUi.menu.switch_connection'),
    menuAddAccount: t('ux_p3_settings.connection.add_account'),
    menuSwitchModeTitle: t('ux_p3_settings.connection.title'),
    menuSwitchModeDetail: t('ux_p3_settings.connection.message'),
    menuSwitchModeConfirm: t('ux_p3_settings.connection.confirm'),
    menuSwitchModeCancel: t('common.cancel'),
    signInOpenApp: t('ux_p3_settings.sign_in_page.open_app'),
    signInDoneAs: t('ux_p3_settings.sign_in_page.done_as', { address: '{address}' }),
    menuClose: t('desktopUi.menu.close'),
    menuQuit: t('desktopUi.menu.quit'),
    menuUndo: t('desktopUi.menu.undo'),
    menuRedo: t('desktopUi.menu.redo'),
    menuCut: t('desktopUi.menu.cut'),
    menuCopy: t('desktopUi.menu.copy'),
    menuPaste: t('desktopUi.menu.paste'),
    menuSelectAll: t('desktopUi.menu.select_all'),
    menuSearch: t('desktopUi.menu.search'),
    // Edit > Search on a settings page searches the settings (settings-p3-18).
    menuSearchSettings: t('settings.search_placeholder'),
    menuRefresh: t('desktopUi.menu.refresh'),
    menuRefreshView: t('ux_p2_pim_cm.menu_refresh'),
    menuReadingPane: t('desktopUi.menu.reading_pane'),
    menuPaneRight: t('desktopUi.menu.pane_right'),
    menuPaneBelow: t('desktopUi.menu.pane_below'),
    menuPaneOff: t('desktopUi.menu.pane_off'),
    menuZoomIn: t('desktopUi.menu.zoom_in'),
    menuZoomOut: t('desktopUi.menu.zoom_out'),
    menuZoomReset: t('desktopUi.menu.zoom_reset'),
    menuFullScreen: t('desktopUi.menu.full_screen'),
    menuToggleDevTools: t('desktopDevTools.menu_toggle'),
    menuReply: t('context_menu.reply'),
    menuReplyAll: t('context_menu.reply_all'),
    menuForward: t('context_menu.forward'),
    menuMarkRead: t('context_menu.mark_read'),
    menuMarkUnread: t('context_menu.mark_unread'),
    menuStar: t('context_menu.star'),
    menuUnstar: t('context_menu.unstar'),
    menuMove: t('context_menu.move_to_dialog'),
    menuArchive: t('context_menu.archive'),
    menuSpam: t('context_menu.mark_as_spam'),
    menuDelete: t('context_menu.delete'),
    menuOpenInWindow: t('desktopUi.menu.open_in_window'),
    menuGoInbox: t('sidebar.mailboxes.inbox'),
    menuNextTab: t('shortcuts.tabs.next'),
    menuPreviousTab: t('shortcuts.tabs.previous'),
    menuReopenTab: t('shortcuts.tabs.reopen'),
    menuGoToday: t('ux_p2_pim_cm.menu_today'),
    menuGoNextPeriod: t('ux_p2_pim_cm.menu_next_period'),
    menuGoPreviousPeriod: t('ux_p2_pim_cm.menu_previous_period'),
    menuGoSent: t('sidebar.mailboxes.sent'),
    menuGoDrafts: t('sidebar.mailboxes.drafts'),
    menuGoNext: t('desktopUi.menu.next_message'),
    menuGoPrevious: t('desktopUi.menu.previous_message'),
    menuGoNextUnread: t('desktopUi.menu.next_unread'),
    menuGoMail: t('desktopUi.menu.mail'),
    menuGoCalendar: t('sidebar.calendar'),
    menuGoContacts: t('sidebar.contacts'),
    menuGoFiles: t('desktopUi.menu.files'),
    menuNewEvent: t('calendar.events.new_event'),
    menuNewTask: t('calendar.events.new_task'),
    menuNewContact: t('contacts.create_new'),
    menuNewFolder: t('menuAudit.files_new_folder'),
    menuUploadFiles: t('menuAudit.files_upload_files'),
    menuImport: t('mail_import.menu_import'),
    menuSearchEvents: t('calendar.search.title'),
    menuSearchContacts: t('ux_pim_menu.search_contacts'),
    menuSearchFiles: t('ux_pim_menu.search_files'),
    menuImportMenu: t('ux_pim_menu.import'),
    menuImportMail: t('ux_pim_menu.import_mail'),
    menuImportCalendar: t('ux_pim_menu.import_calendar'),
    menuImportContacts: t('ux_pim_menu.import_contacts'),
    menuDay: t('calendar.views.day'),
    menuWeek: t('calendar.views.week'),
    menuMonth: t('calendar.views.month'),
    menuAgenda: t('calendar.views.agenda'),
    menuSend: t('email_composer.send'),
    menuSaveDraft: t('desktopMenus.save_draft'),
    menuAttach: t('desktopMenus.attach_files'),
    menuGoBack: t('desktopUi.menu.back'),
    menuGoForward: t('desktopUi.menu.forward'),
    menuMinimize: t('desktopUi.menu.minimize'),
    menuCycle: t('desktopUi.menu.next_window'),
    menuShortcuts: t('desktopUi.menu.shortcuts'),
    menuDocs: t('desktopUi.menu.docs'),
    menuSettings: t('desktopUi.menu.settings'),
    menuAbout: t('desktopUi.menu.about'),
    menuExit: t('desktopMenuBar.exit'),
    menuShowMenuBar: t('desktopMenuBar.always_show_label'),
    trayNewMessage: t('email_composer.new_message'),
    trayLockNow: t('appLock.lock_now'),
    menuLockNow: t('appLock.lock_now'),
    menuUnlock: t('appLock.unlock'),
    trayUnread: t('email_list.sections.unread'),
    trayPause: t('desktopMenuBar.tray_pause'),
    trayPauseHour: t('desktopMenuBar.tray_pause_hour'),
    trayPauseTomorrow: t('desktopMenuBar.tray_pause_tomorrow'),
    trayResume: t('desktopMenuBar.tray_resume'),
    trayOpen: t('desktopMenuBar.tray_open'),
    trayQuit: t('desktopMenuBar.tray_quit'),
    trayExit: t('desktopMenuBar.tray_exit'),
    contextCut: t('desktopUi.menu.cut'),
    contextCopy: t('desktopUi.menu.copy'),
    contextPaste: t('desktopUi.menu.paste'),
    contextSelectAll: t('desktopUi.menu.select_all'),
    contextAddToDictionary: t('desktopUi.context.add_to_dictionary', { word: '{word}' }),
    contextNoSuggestions: t('desktopUi.context.no_suggestions'),
    contextOpenLink: t('desktopUi.context.open_link'),
    contextCopyLink: t('desktopUi.context.copy_link'),
    contextCopyAddress: t('desktopUi.context.copy_address'),
    contextSaveImage: t('desktopUi.context.save_image'),
    contextCopyImage: t('desktopUi.context.copy_image'),
    contextSearchMail: t('desktop_mail.context_search_mail', { text: '{text}' }),
    unsavedTitle: t('desktopUi.closing.unsaved_title'),
    unsavedDocuments: t('documents.not_confirmed', { names: '{names}' }),
    unsavedDetail: t('desktopUi.closing.unsaved_detail'),
    closeAnyway: t('desktopUi.closing.close_anyway'),
    unsentTitle: t('desktopUi.closing.unsent_title'),
    unsentOne: t('desktopUi.closing.unsent_one'),
    unsentMany: t('desktopUi.closing.unsent_many', { count: '{count}' }),
    closeNow: t('desktopUi.closing.quit'),
    leaveTitle: t('desktopUi.closing.leave_title'),
    leaveDetail: t('desktopUi.closing.leave_detail'),
    leave: t('desktopUi.closing.leave'),
    stay: t('desktopUi.closing.stay'),
  };
}

/** Test helper. */
export function resetDesktopLanguages(): void {
  ui = '';
  labels = undefined;
  composers.clear();
}
