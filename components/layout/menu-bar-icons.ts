import {
  Archive, ArrowLeft, ArrowRight, Calendar, CalendarPlus, CheckSquare, ChevronRight, Clipboard, Copy,
  Download, ExternalLink, FolderInput, Forward, Inbox, Info, Keyboard, Lock, LogOut, Mail, MailOpen,
  Maximize2, Minus, Paperclip, PanelRight, Printer, RefreshCw, Reply, ReplyAll, Save, Scissors, Search, Send,
  Settings, ShieldAlert, SquarePen, Star, Trash2, Undo, Redo, Upload, UserPlus, ZoomIn, ZoomOut, Server,
  RotateCcw, Power, FolderPlus, FolderOpen, ListCheck, LayoutBottombar, PanelRightClose, ChevronLeft, Users,
  AppWindow, HelpCircle, PenSquare, FilePen, Columns1, Columns3, LayoutGrid, LayoutList, CalendarDot,
  ArrowUpCircle, Folder,
  X,
} from "@/components/icons";

type Glyph = React.ComponentType<{ className?: string }>;

/**
 * The icon of each line of the shell's menus, by its id (src/main/menu.ts in the desktop
 * repo; a role's line comes as `role.<role>`), so the bar's menus look like every other
 * menu in the app. A shell that sends no ids gets the lines without icons.
 */
export const MENU_BAR_ICONS: Record<string, Glyph> = {
  "file.newMessage": SquarePen, "file.newEvent": CalendarPlus, "file.newTask": ListCheck, "file.newContact": UserPlus,
  "file.newFolder": FolderPlus, "file.uploadFiles": Upload,
  "file.quickCompose": PenSquare, "file.newWindow": ExternalLink, "file.open": FolderOpen, "file.saveAs": Save,
  "file.print": Printer, "file.savePdf": Download,
  "file.import": Upload, "file.importMenu": Upload, "file.importCalendar": Upload, "file.importContacts": Upload,
  "file.settings": Settings, "app.settings": Settings, "file.switchMode": Server, "file.lock": Lock, "file.close": X,
  "file.quit": Power, "role.quit": Power, "role.close": X,
  "role.undo": Undo, "role.redo": Redo, "role.cut": Scissors, "role.copy": Copy, "role.paste": Clipboard,
  "role.selectAll": CheckSquare, "role.selectall": CheckSquare, "edit.search": Search,
  "view.refresh": RefreshCw, "view.calendar.day": Columns1, "view.calendar.week": Columns3,
  "view.calendar.month": LayoutGrid, "view.calendar.agenda": LayoutList, "view.readingPane": PanelRight,
  "view.layout.split": PanelRight, "view.layout.horizontal": LayoutBottombar, "view.layout.focus": PanelRightClose,
  "view.zoomIn": ZoomIn, "view.zoomOut": ZoomOut, "view.zoomReset": RotateCcw,
  "role.togglefullscreen": Maximize2, "role.toggleFullScreen": Maximize2, "view.fullScreen": Maximize2,
  "compose.send": Send, "compose.saveDraft": Save, "compose.attach": Paperclip,
  "message.reply": Reply, "message.replyAll": ReplyAll, "message.forward": Forward, "message.markRead": MailOpen,
  "message.markUnread": Mail, "message.star": Star, "message.move": FolderInput, "message.archive": Archive,
  "message.spam": ShieldAlert, "message.delete": Trash2, "message.openWindow": ExternalLink,
  "go.inbox": Inbox, "go.sent": Send, "go.drafts": FilePen, "go.nextMessage": ChevronRight, "go.previousMessage": ChevronLeft,
  "go.nextUnread": ChevronRight, "go.mail": Mail, "go.calendar": Calendar, "go.contacts": Users, "go.files": Folder,
  "go.back": ArrowLeft, "go.forward": ArrowRight, "go.today": CalendarDot, "go.nextPeriod": ChevronRight,
  "go.previousPeriod": ChevronLeft,
  "window.minimize": Minus, "role.minimize": Minus, "window.cycle": AppWindow,
  "help.shortcuts": Keyboard, "help.docs": HelpCircle, "help.updates": ArrowUpCircle, "help.restart": RefreshCw, "help.about": Info,
  "role.about": Info, "app.lock": Lock, "file.unlock": Lock, "app.logout": LogOut,
};
