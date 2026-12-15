// The reader's notice row (ReaderNotice in components/email/reader-banners.tsx)
// as the kit's InfoBar and BarButton copy it: its row, its icon and its actions. Kept
// equal to the app's by plugin-ui-kit.test.tsx. Not part of the kit's API.

/** The notice row: the icon, then the text. */
export const KIT_NOTICE_ROW_CLASS = "flex items-start gap-2 py-1 text-sm";
/** The notice's icon: plain, on the first line of text. */
export const KIT_NOTICE_ICON_CLASS = "w-4 h-4 mt-0.5 flex-shrink-0";
/** A notice action: plain until pointed at, at least 36 px high. */
export const KIT_NOTICE_ACTION_CLASS = "inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground hover:bg-muted px-3 py-1.5 rounded-md transition-colors min-h-9 text-start disabled:opacity-50";
