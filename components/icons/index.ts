"use client";

// Bulwark's icon set. Every icon the UI draws is imported from here, so the
// pack behind it is a one-file decision. The export names are the app's own
// (they started out as Lucide names); the glyphs come from Tabler Icons (MIT).
//
// One glyph per meaning: the same thing draws the same export everywhere
// (see components/icons/__tests__/icon-consistency.test.ts). FolderSync is
// the closest glyph for synced folders (folders).
//
// Icons chosen by name at runtime (sidebar apps, message-list tabs) resolve
// through ./named instead.

import {
  IconAccessible,
  IconAlarmSnooze,
  IconAlertCircle,
  IconAlertTriangle,
  IconAppWindow,
  IconArchive,
  IconArrowBigUpLine,
  IconCopyX,
  IconCircleArrowUp,
  IconBed,
  IconBell,
  IconBellRinging,
  IconBook,
  IconBookmark,
  IconBriefcase,
  IconBus,
  IconCalendar,
  IconCalendarEvent,
  IconCalendarWeek,
  IconCamera,
  IconCar,
  IconCircleCheck,
  IconSquareCheck,
  IconClipboard,
  IconClock,
  IconCloud,
  IconColumns1,
  IconColumns2,
  IconColumns3,
  IconCopy,
  IconCopyPlus,
  IconDatabase,
  IconDownload,
  IconFilePencil,
  IconExternalLink,
  IconEye,
  IconFile,
  IconFileMusic,
  IconFileCode,
  IconPhoto,
  IconFileText,
  IconFilter,
  IconFlag,
  IconFlask,
  IconFolder,
  IconFolderOpen,
  IconFolders,
  IconWorld,
  IconHelpCircle,
  IconIcons,
  IconId,
  IconInfoCircle,
  IconKey,
  IconKeyboard,
  IconLabel,
  IconLabelImportant,
  IconStack,
  IconLayoutBottombar,
  IconLayoutGrid,
  IconLayoutList,
  IconTemplate,
  IconBulb,
  IconLink,
  IconList,
  IconListCheck,
  IconLock,
  IconMail,
  IconMailOpened,
  IconMapPin,
  IconArrowAutofitWidth,
  IconMessageReport,
  IconMessage,
  IconMessages,
  IconDeviceDesktop,
  IconMoon,
  IconPalette,
  IconLayoutNavbar,
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarLeftExpand,
  IconLayoutSidebarRight,
  IconLayoutSidebarRightCollapse,
  IconLayoutSidebarRightExpand,
  IconPlayerPause,
  IconPlane,
  IconToolsKitchen2,
  IconRosetteDiscountCheck,
  IconPlayerStop,
  IconEdit,
  IconPencil,
  IconPhone,
  IconPinned,
  IconPlayerPlay,
  IconPointer,
  IconPresentation,
  IconPuzzle,
  IconQuote,
  IconDeviceFloppy,
  IconScale,
  IconSend,
  IconSettings,
  IconShield,
  IconAdjustmentsHorizontal,
  IconShieldCheck,
  IconDeviceMobile,
  IconStack2,
  IconSun,
  IconTable,
  IconTag,
  IconTicket,
  IconTrain,
  IconTrash,
  IconTrashX,
  IconTruck,
  IconUser,
  IconVideo,
  IconBolt,
} from '@tabler/icons-react';
import { withFilled } from './icon-style';

export type { TablerIcon as AppIcon, IconProps as AppIconProps } from '@tabler/icons-react';

export {
  IconActivity as Activity,
  IconAlignCenter as AlignCenter,
  IconAlignLeft as AlignLeft,
  IconAlignRight as AlignRight,
  IconArrowBarToDown as ArrowDownToLine,
  IconArrowBarToUp as ArrowUpToLine,
  IconArrowDown as ArrowDown,
  IconArrowLeft as ArrowLeft,
  IconArrowLeftRight as ArrowLeftRight,
  IconArrowRight as ArrowRight,
  IconArrowUp as ArrowUp,
  IconArrowsSort as ArrowUpDown,
  IconBan as Ban,
  IconRosetteDiscountCheckFilled as BadgeCheck,
  IconBaseline as Baseline,
  IconBellOff as BellOff,
  IconBold as Bold,
  IconBook2 as Book,
  IconBox as Box,
  IconBraces as Braces,
  IconBrush as FormatPainter,
  IconBuilding as Building,
  IconBuilding as Building2,
  IconCake as Cake,
  IconCalendarCheck as CalendarCheck,
  IconCalendarClock as CalendarClock,
  IconCalendarDot as CalendarDot,
  IconCalendarDue as CalendarDue,
  IconCalendarPlus as CalendarPlus,
  IconCalendarX as CalendarX,
  IconCheck as Check,
  IconChecks as CheckCheck,
  IconChevronDown as ChevronDown,
  IconChevronLeft as ChevronLeft,
  IconChevronRight as ChevronRight,
  IconChevronUp as ChevronUp,
  IconCircle as Circle,
  IconCircleDashed as CircleDashed,
  IconClearAll as ClearAll,
  IconClockExclamation as ClockExclamation,
  IconCloudOff as CloudOff,
  IconCloudUpload as CloudUpload,
  IconCode as Code,
  IconColumnInsertLeft as ColumnInsertLeft,
  IconColumnInsertRight as ColumnInsertRight,
  IconColumnRemove as ColumnRemove,
  IconCornerDownLeft as CornerDownLeft,
  IconCursorText as CursorText,
  IconDots as Ellipsis,
  IconExclamationMark as ExclamationMark,
  IconEyeOff as EyeOff,
  IconFileZip as FileArchive,
  IconFilePlus as FilePlus,
  IconFileSpreadsheet as FileSpreadsheet,
  IconFileSymlink as FileSymlink,
  IconMovie as FileVideo,
  IconFilterCog as FilterCog,
  IconFishHook as FishHook,
  IconFold as FoldVertical,
  IconFolderDown as FolderInput,
  IconFolderPlus as FolderPlus,
  IconFolderSearch as FolderSearch,
  IconFolderUp as FolderUp,
  IconFolderX as FolderX,
  IconArrowForwardUp as Forward,
  IconGridDots as Grid3x3,
  IconGripHorizontal as GripHorizontal,
  IconGripVertical as GripVertical,
  IconHandStop as Hand,
  IconHandLoveYou as HandLoveYou,
  IconH1 as Heading1,
  IconH2 as Heading2,
  IconHash as Hash,
  IconHeart as Heart,
  IconHeartRateMonitor as HeartRateMonitor,
  IconHighlight as Highlighter,
  IconHistory as History,
  IconInbox as Inbox,
  IconItalic as Italic,
  IconLanguage as Languages,
  IconLicense as License,
  IconListNumbers as ListOrdered,
  IconLoader2 as Loader2,
  IconLogin as LogIn,
  IconLogout as LogOut,
  IconLogs as Logs,
  IconMailCheck as MailCheck,
  IconMailForward as MailForward,
  IconMailX as MailX,
  IconMaximize as Maximize2,
  IconMenu2 as Menu,
  IconArrowMerge as Merge,
  IconMinimize as Minimize2,
  IconMinus as Minus,
  IconDots as MoreHorizontal,
  IconDotsVertical as MoreVertical,
  IconNotebook as NotebookPen,
  IconPackage as Package,
  IconBeach as Palmtree,
  IconBeach as PalmtreeIcon,
  IconPaperclip as Paperclip,
  IconPassword as Password,
  IconRestore as Restore,
  IconShoppingBag as ShoppingBag,
  IconVector as PenTool,
  IconPinnedOff as PinOff,
  IconPlugConnected as PlugConnected,
  IconPlus as Plus,
  IconPower as Power,
  IconPrinter as Printer,
  IconQrcode as QrCode,
  IconArrowForward as Redo,
  IconRefresh as RefreshCw,
  IconClearFormatting as RemoveFormatting,
  IconRepeat as Repeat,
  IconArrowBackUp as Reply,
  IconArrowBackUpDouble as ReplyAll,
  IconRotate as RotateCcw,
  IconRotateClockwise as RotateCw,
  IconRowInsertBottom as RowInsertBottom,
  IconRowInsertTop as RowInsertTop,
  IconRowRemove as RowRemove,
  IconLayoutRows as Rows3,
  IconRss as Rss,
  IconScissors as Scissors,
  IconSearch as Search,
  IconZoomCancel as SearchX,
  IconServer as Server,
  IconShare as Share,
  IconShieldExclamation as ShieldAlert,
  IconArrowsShuffle as Shuffle,
  IconSignature as Signature,
  IconSortAscending as SortAscending,
  IconSortDescending as SortDescending,
  IconSpeakerphone as Speakerphone,
  IconTextSpellcheck as SpellCheck,
  IconSquare as Square,
  IconStar as Star,
  IconStarOff as StarOff,
  IconNote as StickyNote,
  IconBuildingStore as Store,
  IconStrikethrough as Strikethrough,
  IconSubtask as Subtask,
  IconColorSwatch as SwatchBook,
  IconTableOff as TableOff,
  IconTerminal as Terminal,
  IconTextDirectionRtl as TextDirectionRtl,
  IconTypography as Type,
  IconAlphabetLatin as Typeface,
  IconUnderline as Underline,
  IconArrowBack as Undo,
  IconArrowsVertical as UnfoldVertical,
  IconLockOpen as Unlock,
  IconUpload as Upload,
  IconUserCheck as UserCheck,
  IconUserCircle as UserCircle,
  IconUserMinus as UserMinus,
  IconUserPlus as UserPlus,
  IconUsers as Users,
  IconUsersGroup as UsersGroup,
  IconUserShield as UserShield,
  IconUsersPlus as UsersPlus,
  IconVolume2 as Volume2,
  IconVolumeOff as VolumeOff,
  IconWand as Wand,
  IconWindowMinimize as WindowMinimize,
  IconTool as Wrench,
  IconX as X,
  IconZoomIn as ZoomIn,
  IconZoomOut as ZoomOut,
} from '@tabler/icons-react';

export const Accessibility = /* @__PURE__ */ withFilled('Accessibility', IconAccessible);
export const AlarmSnooze = /* @__PURE__ */ withFilled('AlarmSnooze', IconAlarmSnooze);
export const AlertCircle = /* @__PURE__ */ withFilled('AlertCircle', IconAlertCircle);
export const AlertTriangle = /* @__PURE__ */ withFilled('AlertTriangle', IconAlertTriangle);
export const AppWindow = /* @__PURE__ */ withFilled('AppWindow', IconAppWindow);
export const Archive = /* @__PURE__ */ withFilled('Archive', IconArchive);
export const ArrowBigUpDash = /* @__PURE__ */ withFilled('ArrowBigUpDash', IconArrowBigUpLine);
export const CopyX = /* @__PURE__ */ withFilled('CopyX', IconCopyX);
export const ArrowUpCircle = /* @__PURE__ */ withFilled('ArrowUpCircle', IconCircleArrowUp);
export const Bed = /* @__PURE__ */ withFilled('Bed', IconBed);
export const Bell = /* @__PURE__ */ withFilled('Bell', IconBell);
export const BellRinging = /* @__PURE__ */ withFilled('BellRinging', IconBellRinging);
export const BookOpen = /* @__PURE__ */ withFilled('BookOpen', IconBook);
export const Bookmark = /* @__PURE__ */ withFilled('Bookmark', IconBookmark);
export const Briefcase = /* @__PURE__ */ withFilled('Briefcase', IconBriefcase);
export const Bus = /* @__PURE__ */ withFilled('Bus', IconBus);
export const Calendar = /* @__PURE__ */ withFilled('Calendar', IconCalendar);
export const CalendarEvent = /* @__PURE__ */ withFilled('CalendarEvent', IconCalendarEvent);
export const CalendarWeek = /* @__PURE__ */ withFilled('CalendarWeek', IconCalendarWeek);
export const Camera = /* @__PURE__ */ withFilled('Camera', IconCamera);
export const Car = /* @__PURE__ */ withFilled('Car', IconCar);
export const CheckCircle = /* @__PURE__ */ withFilled('CheckCircle', IconCircleCheck);
export const CheckCircle2 = /* @__PURE__ */ withFilled('CheckCircle2', IconCircleCheck);
export const CheckSquare = /* @__PURE__ */ withFilled('CheckSquare', IconSquareCheck);
export const Clipboard = /* @__PURE__ */ withFilled('Clipboard', IconClipboard);
export const Clock = /* @__PURE__ */ withFilled('Clock', IconClock);
export const Cloud = /* @__PURE__ */ withFilled('Cloud', IconCloud);
export const Columns1 = /* @__PURE__ */ withFilled('Columns1', IconColumns1);
export const Columns2 = /* @__PURE__ */ withFilled('Columns2', IconColumns2);
export const Columns3 = /* @__PURE__ */ withFilled('Columns3', IconColumns3);
export const Copy = /* @__PURE__ */ withFilled('Copy', IconCopy);
export const CopyPlus = /* @__PURE__ */ withFilled('CopyPlus', IconCopyPlus);
export const Database = /* @__PURE__ */ withFilled('Database', IconDatabase);
export const Download = /* @__PURE__ */ withFilled('Download', IconDownload);
export const FilePen = /* @__PURE__ */ withFilled('FilePen', IconFilePencil);
export const ExternalLink = /* @__PURE__ */ withFilled('ExternalLink', IconExternalLink);
export const Eye = /* @__PURE__ */ withFilled('Eye', IconEye);
export const File = /* @__PURE__ */ withFilled('File', IconFile);
export const FileAudio = /* @__PURE__ */ withFilled('FileAudio', IconFileMusic);
export const FileCode = /* @__PURE__ */ withFilled('FileCode', IconFileCode);
export const FileImage = /* @__PURE__ */ withFilled('FileImage', IconPhoto);
export const FileText = /* @__PURE__ */ withFilled('FileText', IconFileText);
export const Filter = /* @__PURE__ */ withFilled('Filter', IconFilter);
export const Flag = /* @__PURE__ */ withFilled('Flag', IconFlag);
export const FlaskConical = /* @__PURE__ */ withFilled('FlaskConical', IconFlask);
export const Folder = /* @__PURE__ */ withFilled('Folder', IconFolder);
export const FolderOpen = /* @__PURE__ */ withFilled('FolderOpen', IconFolderOpen);
export const FolderSync = /* @__PURE__ */ withFilled('FolderSync', IconFolders);
export const Globe = /* @__PURE__ */ withFilled('Globe', IconWorld);
export const HelpCircle = /* @__PURE__ */ withFilled('HelpCircle', IconHelpCircle);
export const Icons = /* @__PURE__ */ withFilled('Icons', IconIcons);
export const Id = /* @__PURE__ */ withFilled('Id', IconId);
export const Image = /* @__PURE__ */ withFilled('Image', IconPhoto);
export const ImageIcon = /* @__PURE__ */ withFilled('ImageIcon', IconPhoto);
export const Info = /* @__PURE__ */ withFilled('Info', IconInfoCircle);
export const Key = /* @__PURE__ */ withFilled('Key', IconKey);
export const KeyRound = /* @__PURE__ */ withFilled('KeyRound', IconKey);
export const Keyboard = /* @__PURE__ */ withFilled('Keyboard', IconKeyboard);
export const LabelIcon = /* @__PURE__ */ withFilled('LabelIcon', IconLabel);
export const LabelImportant = /* @__PURE__ */ withFilled('LabelImportant', IconLabelImportant);
export const Layers = /* @__PURE__ */ withFilled('Layers', IconStack);
export const LayoutBottombar = /* @__PURE__ */ withFilled('LayoutBottombar', IconLayoutBottombar);
export const LayoutGrid = /* @__PURE__ */ withFilled('LayoutGrid', IconLayoutGrid);
export const LayoutList = /* @__PURE__ */ withFilled('LayoutList', IconLayoutList);
export const LayoutTemplate = /* @__PURE__ */ withFilled('LayoutTemplate', IconTemplate);
export const Lightbulb = /* @__PURE__ */ withFilled('Lightbulb', IconBulb);
export const Link = /* @__PURE__ */ withFilled('Link', IconLink);
export const List = /* @__PURE__ */ withFilled('List', IconList);
export const ListCheck = /* @__PURE__ */ withFilled('ListCheck', IconListCheck);
export const Lock = /* @__PURE__ */ withFilled('Lock', IconLock);
export const Mail = /* @__PURE__ */ withFilled('Mail', IconMail);
export const MailOpen = /* @__PURE__ */ withFilled('MailOpen', IconMailOpened);
export const MapPin = /* @__PURE__ */ withFilled('MapPin', IconMapPin);
export const FitWidth = /* @__PURE__ */ withFilled('FitWidth', IconArrowAutofitWidth);
export const MessageReport = /* @__PURE__ */ withFilled('MessageReport', IconMessageReport);
export const MessageSquare = /* @__PURE__ */ withFilled('MessageSquare', IconMessage);
export const MessagesSquare = /* @__PURE__ */ withFilled('MessagesSquare', IconMessages);
export const Monitor = /* @__PURE__ */ withFilled('Monitor', IconDeviceDesktop);
export const Moon = /* @__PURE__ */ withFilled('Moon', IconMoon);
export const Palette = /* @__PURE__ */ withFilled('Palette', IconPalette);
export const PanelTop = /* @__PURE__ */ withFilled('PanelTop', IconLayoutNavbar);
export const PanelLeftClose = /* @__PURE__ */ withFilled('PanelLeftClose', IconLayoutSidebarLeftCollapse);
export const PanelLeftOpen = /* @__PURE__ */ withFilled('PanelLeftOpen', IconLayoutSidebarLeftExpand);
export const PanelRight = /* @__PURE__ */ withFilled('PanelRight', IconLayoutSidebarRight);
export const PanelRightClose = /* @__PURE__ */ withFilled('PanelRightClose', IconLayoutSidebarRightCollapse);
export const PanelRightOpen = /* @__PURE__ */ withFilled('PanelRightOpen', IconLayoutSidebarRightExpand);
export const Pause = /* @__PURE__ */ withFilled('Pause', IconPlayerPause);
export const Plane = /* @__PURE__ */ withFilled('Plane', IconPlane);
export const Restaurant = /* @__PURE__ */ withFilled('Restaurant', IconToolsKitchen2);
export const RosetteDiscountCheck = /* @__PURE__ */ withFilled('RosetteDiscountCheck', IconRosetteDiscountCheck);
export const Stop = /* @__PURE__ */ withFilled('Stop', IconPlayerStop);
export const PenSquare = /* @__PURE__ */ withFilled('PenSquare', IconEdit);
export const Pencil = /* @__PURE__ */ withFilled('Pencil', IconPencil);
export const Phone = /* @__PURE__ */ withFilled('Phone', IconPhone);
export const Pin = /* @__PURE__ */ withFilled('Pin', IconPinned);
export const Play = /* @__PURE__ */ withFilled('Play', IconPlayerPlay);
export const Pointer = /* @__PURE__ */ withFilled('Pointer', IconPointer);
export const Presentation = /* @__PURE__ */ withFilled('Presentation', IconPresentation);
export const Puzzle = /* @__PURE__ */ withFilled('Puzzle', IconPuzzle);
export const Quote = /* @__PURE__ */ withFilled('Quote', IconQuote);
export const Save = /* @__PURE__ */ withFilled('Save', IconDeviceFloppy);
export const Scale = /* @__PURE__ */ withFilled('Scale', IconScale);
export const Send = /* @__PURE__ */ withFilled('Send', IconSend);
export const Settings = /* @__PURE__ */ withFilled('Settings', IconSettings);
export const Shield = /* @__PURE__ */ withFilled('Shield', IconShield);
export const SlidersHorizontal = /* @__PURE__ */ withFilled('SlidersHorizontal', IconAdjustmentsHorizontal);
export const ShieldCheck = /* @__PURE__ */ withFilled('ShieldCheck', IconShieldCheck);
export const Smartphone = /* @__PURE__ */ withFilled('Smartphone', IconDeviceMobile);
export const SquarePen = /* @__PURE__ */ withFilled('SquarePen', IconEdit);
export const Stack2 = /* @__PURE__ */ withFilled('Stack2', IconStack2);
export const Sun = /* @__PURE__ */ withFilled('Sun', IconSun);
export const Table = /* @__PURE__ */ withFilled('Table', IconTable);
export const Tag = /* @__PURE__ */ withFilled('Tag', IconTag);
export const Ticket = /* @__PURE__ */ withFilled('Ticket', IconTicket);
export const Train = /* @__PURE__ */ withFilled('Train', IconTrain);
export const Trash2 = /* @__PURE__ */ withFilled('Trash2', IconTrash);
export const TrashX = /* @__PURE__ */ withFilled('TrashX', IconTrashX);
export const TriangleAlert = /* @__PURE__ */ withFilled('TriangleAlert', IconAlertTriangle);
export const Truck = /* @__PURE__ */ withFilled('Truck', IconTruck);
export const User = /* @__PURE__ */ withFilled('User', IconUser);
export const Video = /* @__PURE__ */ withFilled('Video', IconVideo);
export const Zap = /* @__PURE__ */ withFilled('Zap', IconBolt);
