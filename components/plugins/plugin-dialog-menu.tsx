'use client';

import { useTranslations } from 'next-intl';
import { ContextMenu, ContextMenuItem } from '@/components/ui/context-menu';
import { useContextMenu } from '@/hooks/use-context-menu';
import { MoreVertical, Power } from '@/components/icons';
import { cn } from '@/lib/cn';

/**
 * Where the menu in a plugin dialog's header stands: above every plugin
 * dialog layer (z-index 100000, and 100001 for a dialog on top of another)
 * and the lists drawn in them (plugin-iframe-slot.tsx). Nothing the plugin
 * draws can cover "Turn off", however many dialogs it opens.
 */
export const PLUGIN_DIALOG_MENU_Z = 100002;

/**
 * The "⋮" menu in the header of a plugin's dialog or full-screen view: the
 * way out of a plugin that keeps asking. `size`: compact in a popover's
 * one-line header, touch (44 px) on a phone.
 */
export function PluginDialogMenu({ name, onTurnOff, size = 'regular' }: { name: string; onTurnOff: () => void; size?: 'compact' | 'regular' | 'touch' }) {
  const t = useTranslations('plugins.dialog');
  const menu = useContextMenu<null>();
  const open = menu.contextMenu.isOpen;
  return (
    <div className="relative flex-shrink-0">
      <button
        type="button"
        onClick={(e) => (open ? menu.closeContextMenu() : menu.openContextMenuFrom(e.currentTarget, null, 'end'))}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('plugin_menu', { name })}
        title={t('plugin_menu', { name })}
        data-plugin-dialog-menu=""
        className={cn(
          size === 'compact' ? 'p-1' : size === 'touch' ? 'grid h-11 w-11 place-items-center' : 'p-1.5',
          'rounded-md hover:bg-muted transition-colors duration-150 text-muted-foreground hover:text-foreground',
          open && 'bg-muted text-foreground',
        )}
      >
        <MoreVertical className={size === 'compact' ? 'w-4 h-4' : 'w-5 h-5'} />
      </button>
      <ContextMenu ref={menu.menuRef} isOpen={open} position={menu.contextMenu.position} onClose={menu.closeContextMenu} label={t('plugin_menu', { name })} zIndex={PLUGIN_DIALOG_MENU_Z}>
        <ContextMenuItem
          icon={Power}
          label={t('turn_off', { name })}
          destructive
          onClick={() => { menu.closeContextMenu(); onTurnOff(); }}
        />
      </ContextMenu>
    </div>
  );
}
