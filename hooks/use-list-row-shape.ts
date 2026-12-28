import { useSettingsStore } from '@/stores/settings-store';
import { effectiveMailLayout, type CardLines } from '@/stores/settings-state';
import { useUIStore } from '@/stores/ui-store';

export interface ListRowShape {
  /** Sender, subject and date on one line instead of stacked. */
  oneLine: boolean;
  /** A table: rows of cells under titles, on the columns the user has. */
  table: boolean;
  /** Stacked rows as cards of two or three lines; 0 for Bulwark's own rows. */
  cardLines: CardLines;
}

/**
 * How the message list draws its rows.
 *
 * The focused list and the bottom reading pane both give the list the full
 * width, so their rows run on one line. Phones fall back to stacked rows.
 * A window too narrow for the split layout's two panes keeps its stacked rows
 * (useDrawnMailLayout): the list is as narrow as the window.
 * A table (#262) shows at any width; phones never have one, nor Mountain View, whose
 * rows are shaped after Gmail. A theme can have the stacked rows as cards.
 */
export function useListRowShape(): ListRowShape {
  const mailLayout = useSettingsStore((state) => effectiveMailLayout(state.mailLayout, state.interfaceLayout, state.simpleMode));
  const mountainView = useSettingsStore((state) => state.interfaceLayout === 'mountain-view');
  const listColumns = useSettingsStore((state) => state.listColumns);
  const cards = useSettingsStore((state) => state.cardLines);
  const isMobile = useUIStore((state) => state.isMobile);
  const table = !isMobile && listColumns && !mountainView;
  const cardLines = isMobile || mountainView || table ? 0 : cards;
  const oneLine = !isMobile && !cardLines && (table || mailLayout !== 'split');
  return { oneLine, table, cardLines };
}
