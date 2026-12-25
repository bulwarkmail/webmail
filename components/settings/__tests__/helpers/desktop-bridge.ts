import { vi } from 'vitest';

/** Opens the page in the desktop app on Windows. `settings` are the app's own, `more` further parts of the bridge. */
export function installBridge(settings: Record<string, unknown> = {}, more: Record<string, unknown> = {}) {
  const status = {
    settings: {
      closeToTray: true, startAtLogin: false, startMinimized: false, attentionOnNewMail: true,
      quietHoursEnabled: false, quietHoursStart: '22:00', quietHoursEnd: '07:00', showShortcut: null,
      ...settings,
    },
    pausedUntil: null,
    shortcutActive: false,
  };
  (window as unknown as { bulwarkDesktop: unknown }).bulwarkDesktop = {
    version: 1,
    platform: 'win32',
    os: {
      getStatus: vi.fn(async () => status),
      defaultAppStatus: vi.fn(async () => ({ mailto: false })),
      onStatusChange: vi.fn(() => () => {}),
      setSettings: vi.fn(async () => status),
      openDefaultAppSettings: vi.fn(),
    },
    ...more,
  };
}
