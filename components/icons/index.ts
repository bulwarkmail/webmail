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

export const Accessibility = withFilled('Accessibility', IconAccessible);
export const AlarmSnooze = withFilled('AlarmSnooze', IconAlarmSnooze);
export const AlertCircle = withFilled('AlertCircle', IconAlertCircle);
export const AlertTriangle = withFilled('AlertTriangle', IconAlertTriangle);
export const AppWindow = withFilled('AppWindow', IconAppWindow);
export const Archive = withFilled('Archive', IconArchive);
export const ArrowBigUpDash = withFilled('ArrowBigUpDash', IconArrowBigUpLine);
export const CopyX = withFilled('CopyX', IconCopyX);
export const ArrowUpCircle = withFilled('ArrowUpCircle', IconCircleArrowUp);
export const Bed = withFilled('Bed', IconBed);
export const Bell = withFilled('Bell', IconBell);
export const BellRinging = withFilled('BellRinging', IconBellRinging);
export const BookOpen = withFilled('BookOpen', IconBook);
export const Bookmark = withFilled('Bookmark', IconBookmark);
export const Briefcase = withFilled('Briefcase', IconBriefcase);
export const Bus = withFilled('Bus', IconBus);
export const Calendar = withFilled('Calendar', IconCalendar);
export const CalendarEvent = withFilled('CalendarEvent', IconCalendarEvent);
export const CalendarWeek = withFilled('CalendarWeek', IconCalendarWeek);
export const Camera = withFilled('Camera', IconCamera);
export const Car = withFilled('Car', IconCar);
export const CheckCircle = withFilled('CheckCircle', IconCircleCheck);
export const CheckCircle2 = withFilled('CheckCircle2', IconCircleCheck);
export const CheckSquare = withFilled('CheckSquare', IconSquareCheck);
export const Clipboard = withFilled('Clipboard', IconClipboard);
export const Clock = withFilled('Clock', IconClock);
export const Cloud = withFilled('Cloud', IconCloud);
export const Columns1 = withFilled('Columns1', IconColumns1);
export const Columns2 = withFilled('Columns2', IconColumns2);
export const Columns3 = withFilled('Columns3', IconColumns3);
export const Copy = withFilled('Copy', IconCopy);
export const CopyPlus = withFilled('CopyPlus', IconCopyPlus);
export const Database = withFilled('Database', IconDatabase);
export const Download = withFilled('Download', IconDownload);
export const FilePen = withFilled('FilePen', IconFilePencil);
export const ExternalLink = withFilled('ExternalLink', IconExternalLink);
export const Eye = withFilled('Eye', IconEye);
export const File = withFilled('File', IconFile);
export const FileAudio = withFilled('FileAudio', IconFileMusic);
export const FileCode = withFilled('FileCode', IconFileCode);
export const FileImage = withFilled('FileImage', IconPhoto);
export const FileText = withFilled('FileText', IconFileText);
export const Filter = withFilled('Filter', IconFilter);
export const Flag = withFilled('Flag', IconFlag);
export const FlaskConical = withFilled('FlaskConical', IconFlask);
export const Folder = withFilled('Folder', IconFolder);
export const FolderOpen = withFilled('FolderOpen', IconFolderOpen);
export const FolderSync = withFilled('FolderSync', IconFolders);
export const Globe = withFilled('Globe', IconWorld);
export const HelpCircle = withFilled('HelpCircle', IconHelpCircle);
export const Icons = withFilled('Icons', IconIcons);
export const Id = withFilled('Id', IconId);
export const Image = withFilled('Image', IconPhoto);
export const ImageIcon = withFilled('ImageIcon', IconPhoto);
export const Info = withFilled('Info', IconInfoCircle);
export const Key = withFilled('Key', IconKey);
export const KeyRound = withFilled('KeyRound', IconKey);
export const Keyboard = withFilled('Keyboard', IconKeyboard);
export const LabelIcon = withFilled('LabelIcon', IconLabel);
export const LabelImportant = withFilled('LabelImportant', IconLabelImportant);
export const Layers = withFilled('Layers', IconStack);
export const LayoutBottombar = withFilled('LayoutBottombar', IconLayoutBottombar);
export const LayoutGrid = withFilled('LayoutGrid', IconLayoutGrid);
export const LayoutList = withFilled('LayoutList', IconLayoutList);
export const LayoutTemplate = withFilled('LayoutTemplate', IconTemplate);
export const Lightbulb = withFilled('Lightbulb', IconBulb);
export const Link = withFilled('Link', IconLink);
export const List = withFilled('List', IconList);
export const ListCheck = withFilled('ListCheck', IconListCheck);
export const Lock = withFilled('Lock', IconLock);
export const Mail = withFilled('Mail', IconMail);
export const MailOpen = withFilled('MailOpen', IconMailOpened);
export const MapPin = withFilled('MapPin', IconMapPin);
export const FitWidth = withFilled('FitWidth', IconArrowAutofitWidth);
export const MessageReport = withFilled('MessageReport', IconMessageReport);
export const MessageSquare = withFilled('MessageSquare', IconMessage);
export const MessagesSquare = withFilled('MessagesSquare', IconMessages);
export const Monitor = withFilled('Monitor', IconDeviceDesktop);
export const Moon = withFilled('Moon', IconMoon);
export const Palette = withFilled('Palette', IconPalette);
export const PanelTop = withFilled('PanelTop', IconLayoutNavbar);
export const PanelLeftClose = withFilled('PanelLeftClose', IconLayoutSidebarLeftCollapse);
export const PanelLeftOpen = withFilled('PanelLeftOpen', IconLayoutSidebarLeftExpand);
export const PanelRight = withFilled('PanelRight', IconLayoutSidebarRight);
export const PanelRightClose = withFilled('PanelRightClose', IconLayoutSidebarRightCollapse);
export const PanelRightOpen = withFilled('PanelRightOpen', IconLayoutSidebarRightExpand);
export const Pause = withFilled('Pause', IconPlayerPause);
export const Plane = withFilled('Plane', IconPlane);
export const Restaurant = withFilled('Restaurant', IconToolsKitchen2);
export const RosetteDiscountCheck = withFilled('RosetteDiscountCheck', IconRosetteDiscountCheck);
export const Stop = withFilled('Stop', IconPlayerStop);
export const PenSquare = withFilled('PenSquare', IconEdit);
export const Pencil = withFilled('Pencil', IconPencil);
export const Phone = withFilled('Phone', IconPhone);
export const Pin = withFilled('Pin', IconPinned);
export const Play = withFilled('Play', IconPlayerPlay);
export const Pointer = withFilled('Pointer', IconPointer);
export const Presentation = withFilled('Presentation', IconPresentation);
export const Puzzle = withFilled('Puzzle', IconPuzzle);
export const Quote = withFilled('Quote', IconQuote);
export const Save = withFilled('Save', IconDeviceFloppy);
export const Scale = withFilled('Scale', IconScale);
export const Send = withFilled('Send', IconSend);
export const Settings = withFilled('Settings', IconSettings);
export const Shield = withFilled('Shield', IconShield);
export const SlidersHorizontal = withFilled('SlidersHorizontal', IconAdjustmentsHorizontal);
export const ShieldCheck = withFilled('ShieldCheck', IconShieldCheck);
export const Smartphone = withFilled('Smartphone', IconDeviceMobile);
export const SquarePen = withFilled('SquarePen', IconEdit);
export const Stack2 = withFilled('Stack2', IconStack2);
export const Sun = withFilled('Sun', IconSun);
export const Table = withFilled('Table', IconTable);
export const Tag = withFilled('Tag', IconTag);
export const Ticket = withFilled('Ticket', IconTicket);
export const Train = withFilled('Train', IconTrain);
export const Trash2 = withFilled('Trash2', IconTrash);
export const TrashX = withFilled('TrashX', IconTrashX);
export const TriangleAlert = withFilled('TriangleAlert', IconAlertTriangle);
export const Truck = withFilled('Truck', IconTruck);
export const User = withFilled('User', IconUser);
export const Video = withFilled('Video', IconVideo);
export const Zap = withFilled('Zap', IconBolt);
