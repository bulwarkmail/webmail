import { create } from 'zustand';
import type { Density } from '@/lib/density';
import { persist } from 'zustand/middleware';
import { usePolicyStore } from './policy-store';
import { writePushPreferences } from '@/lib/push-preferences';
import { IS_LITE } from '@/lib/lite';
import { setStalwartSpamHeadersChoice } from '@/lib/trusted-authserv';
import { calendarHooks, settingsHooks } from '@/lib/plugin-hooks';
import { BIRTHDAY_CALENDAR_ID } from '@/lib/birthday-calendar-id';
import { orderForMailbox, type SortLevel } from '@/lib/message-list-order';
import {
  DEFAULT_SETTINGS,
  builtInDefault,
  type InterfaceLayout,
  type SettingsState,
  type SidebarApp,
} from './settings-state';
import type { KeywordDefinition } from './settings-keywords';
import { migrateSettings, normalizeStoredSettings } from './settings-migrations';
import { adminPolicyPatch, adminPolicyReleasePatch, emailKeywordsChosenPatch, sameSettingValue } from './settings-policy';
import { settingForPlugins } from '@/lib/hover-actions';
import { ACCESSIBILITY_DOM_KEYS, applyAccessibility, applyDensity, applyInterfaceLayout } from './settings-dom';
import { cacheLayer, followThemeLayer, layered, normalizeOwnLayout, overridePatch, ownSettings, relayered, withThemeLayer, withoutOverrides } from './settings-layer';
import { isLayoutSetting } from '@/lib/theme-layout';
import { createSettingsSyncActions, startSettingsSync, withUnstampedWrites } from './settings-sync';
import { createSettingsBlobActions } from './settings-blob';

/**
 * Keys the app writes for its own bookkeeping rather than because the user
 * changed a preference. Plugins are neither asked nor told about these: a
 * plugin vetoing "the welcome banner was dismissed" would leave the banner
 * stuck, and reporting it as a preference change is noise.
 *
 * How the line is drawn: a key belongs here when only the app writes it (a
 * dismissed banner, a finished tour) and Settings shows no control for it.
 * Everything else set through updateSetting is a user preference. When the
 * app itself writes a user-facing key (a one-time migration, a default
 * resolved on first connect), the caller passes `{ internal: true }`.
 * Imports, resets and server loads have their own hooks (onSettingsImport,
 * onSettingsReset, onSettingsSync) and do not fire per-key ones.
 */
const BOOKKEEPING_SETTING_KEYS = new Set<string>(['onboardingCompleted', 'tourCompleted', 'emailKeywordsChoiceTracked']);

/**
 * Turning proofreading off, overall or for one plugin, stops text going to a
 * plugin: no plugin may hold that up (onBeforeSettingChange).
 */
function stopsSendingText(key: string, value: unknown, previous: unknown): boolean {
  if (key === 'proofreading') return value === false;
  if (key !== 'proofreadingPlugins' || !value || typeof value !== 'object') return false;
  const before = (previous && typeof previous === 'object' ? previous : {}) as Record<string, unknown>;
  return Object.entries(value as Record<string, unknown>).some(([id, on]) => on === false && before[id] !== false);
}

/**
 * Runs a user's change to one preference through the plugin hooks: asks
 * onBeforeSettingChange first (false keeps the old value), applies it, then
 * tells onSettingChange. With no interceptor registered the change applies
 * synchronously, so inputs bound to the store keep behaving as before.
 * Plugins get it as changeForPlugins shows it.
 */
function changePreference(key: string, value: unknown, previous: unknown, apply: () => void): void {
  const seen = changeForPlugins(key, value, previous);
  if (!seen) {
    apply();
    return;
  }
  const commit = () => {
    apply();
    void settingsHooks.onSettingChange.emit({ key, ...seen });
  };
  if (settingsHooks.onBeforeSettingChange.size === 0 || stopsSendingText(key, value, previous)) {
    commit();
    return;
  }
  void settingsHooks.onBeforeSettingChange.intercept({ key, ...seen }).then((allowed) => {
    if (allowed) commit();
  });
}

/**
 * A change as the setting hooks give it to plugins: the values as
 * settingForPlugins shows them, or null for a change they can't see, a move
 * of the hover bar's team and plugin buttons (#2136).
 */
function changeForPlugins(key: string, value: unknown, previous: unknown): { value: unknown; previous: unknown } | null {
  const seen = settingForPlugins(key, value);
  const seenBefore = settingForPlugins(key, previous);
  return seen !== value && sameSettingValue(seen, seenBefore) ? null : { value: seen, previous: seenBefore };
}

/** The address a trusted sender is kept as: from "Name <email>" the email, in lowercase. */
function trustedSenderAddress(email: string): string {
  const trimmed = email.trim();
  const angleMatch = trimmed.match(/^(.+?)\s*<([^>]+)>$/);
  return (angleMatch ? angleMatch[2] : trimmed).toLowerCase().trim();
}

// A domain-wide trust entry (@company.example), kept in the same list as
// individual addresses so no separate setting, sync or migration is needed.
const TRUSTED_DOMAIN = /^@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

function normalizeTrustedSender(email: string): string | null {
  const value = trustedSenderAddress(email);
  if (value.startsWith('@')) return TRUSTED_DOMAIN.test(value) ? value : null;
  return value || null;
}

/** The domain a `@domain` entry trusts, for showing the domain in the banner. */
export function trustedSenderDomain(email: string): string | undefined {
  const value = trustedSenderAddress(email);
  return TRUSTED_DOMAIN.test(value) ? value.slice(1) : undefined;
}

// The colour goes out as stored: a palette key, or a custom #rrggbb picked in settings.
function toKeywordViews(keywords: KeywordDefinition[]): { id: string; name: string; color: string }[] {
  return keywords.map((k) => ({ id: k.id, name: k.label, color: k.color }));
}


export const useSettingsStore = create<SettingsState>()(
  persist(
    withThemeLayer((set, get) => {
      const applyVisualSettings = () => {
        const state = get();
        applyAccessibility(state);
        applyDensity(state.density, state.interfaceLayout);
        applyInterfaceLayout(state.interfaceLayout, state.density);
      };

      /** Sets what the admin policy changes; true when anything changed. */
      const applyAdminPolicyPatch = (): boolean => {
        const patch = adminPolicyPatch(
          ownSettings(get()) as unknown as Record<string, unknown>,
          usePolicyStore.getState().policy,
        );
        if (Object.keys(patch).length === 0) return false;
        withUnstampedWrites(() => set(patch as Partial<SettingsState>));
        return true;
      };

      const applySetting = <K extends keyof SettingsState>(key: K, value: SettingsState[K]) => {
        set({ [key]: value } as Partial<SettingsState>);

        // Text size, contrast, motion and the other visual accessibility
        // settings live on <html> (lib/accessibility-settings.ts).
        if (key === 'fontSize' || ACCESSIBILITY_DOM_KEYS.has(key)) {
          applyAccessibility(get());
        }

        // Apply density to document root
        if (key === 'density') {
          applyDensity(value as Density, get().interfaceLayout);
        }

        // Swap the shell geometry. Mountain View's list-then-conversation
        // layout is not written into `mailLayout`: see effectiveMailLayout().
        if (key === 'interfaceLayout') {
          applyInterfaceLayout(value as InterfaceLayout, get().density);
        }

        // Notify calendar plugins (e.g. calendar-agenda) when the virtual birthday calendar is toggled, recolored, or filtered
        if (key === 'showBirthdayCalendar' || key === 'birthdayCalendarColor' || key === 'birthdayAddressBooks') {
          void calendarHooks.onCalendarChange.emit({
            calendarId: BIRTHDAY_CALENDAR_ID,
            change: key === 'showBirthdayCalendar' && !value ? 'removed' : 'updated',
          });
        }
      };

      return {
      ...DEFAULT_SETTINGS,

      updateSetting: (key, value, opts) => {
        if (opts?.internal || BOOKKEEPING_SETTING_KEYS.has(key)) {
          applySetting(key, value);
          return;
        }
        changePreference(key, value, get()[key], () => {
          // Under a theme that brings its own layout, a change to the layout is that theme's.
          const under = opts?.own ? null : overridePatch(get(), key, value);
          if (under) {
            set(under);
            applyVisualSettings();
            return;
          }
          applySetting(key, value);
          // The user chose this value, so an admin default no longer replaces it.
          const { explicitSettings } = get();
          if (Object.hasOwn(DEFAULT_SETTINGS, key) && key !== 'explicitSettings' && !explicitSettings.includes(key)) {
            set({ explicitSettings: [...explicitSettings, key] });
            // Whether the focus outline was chosen shows on <html> too.
            if (ACCESSIBILITY_DOM_KEYS.has(key)) applyAccessibility(get());
          }
        });
      },

      applyAdminPolicy: (previous) => {
        const released = previous
          ? adminPolicyReleasePatch(ownSettings(get()) as unknown as Record<string, unknown>, previous, usePolicyStore.getState().policy)
          : {};
        if (Object.keys(released).length > 0) {
          withUnstampedWrites(() => set(released as Partial<SettingsState>));
        }
        if (applyAdminPolicyPatch() || Object.keys(released).length > 0) applyVisualSettings();
      },

      resetToDefaults: () => {
        // The choice to keep settings in sync stays: the confirm says other
        // devices change only when sync is on (settings-p2-18), and a reset
        // turning sync back on would push these defaults to all of them.
        const { savedSearches, settingsSyncDisabled } = get();
        // A theme that is on keeps its layout, without what was changed under it.
        const { themeOverrides } = withoutOverrides(get());
        set({ ...DEFAULT_SETTINGS, savedSearches, settingsSyncDisabled, themeOverrides });
        // The defaults of this instance are the operator's, then the build's.
        applyAdminPolicyPatch();
        applyVisualSettings();
        void settingsHooks.onSettingsReset.emit({});
      },

      resetSettings: (keys) => {
        const { themeOverrides, ownLayout } = get();
        // Under a theme a layout setting goes back to the theme's value; the user's own stays.
        const covered = keys.filter((key) => isLayoutSetting(key) && Object.hasOwn(ownLayout, key));
        if (covered.length > 0) {
          const kept = withoutOverrides(get(), covered);
          if (kept.themeOverrides !== themeOverrides) set(kept);
          applyVisualSettings();
        }
        // What the theme says nothing about is the user's own there, too: the default counts under the theme alone.
        const underTheme = get().themeLayerId === null ? [] : keys.filter((key) => isLayoutSetting(key) && !covered.includes(key) && !usePolicyStore.getState().isSettingLocked(key));
        for (const key of underTheme) get().updateSetting(key as keyof SettingsState, builtInDefault(key) as never);
        const own = keys.filter((key) => !covered.includes(key) && !underTheme.includes(key)).filter((key) => Object.hasOwn(DEFAULT_SETTINGS, key) && key !== 'explicitSettings' && !BOOKKEEPING_SETTING_KEYS.has(key));
        if (own.length === 0) return;
        const before = get() as unknown as Record<string, unknown>;
        const previous = Object.fromEntries(own.map((key) => [key, before[key]]));
        const dropped = new Set(own);
        set({
          ...Object.fromEntries(own.map((key) => [key, builtInDefault(key)])),
          explicitSettings: get().explicitSettings.filter((key) => !dropped.has(key)),
        } as Partial<SettingsState>);
        applyAdminPolicyPatch();
        applyVisualSettings();
        const after = get() as unknown as Record<string, unknown>;
        for (const key of own) {
          const seen = after[key] !== previous[key] ? changeForPlugins(key, after[key], previous[key]) : null;
          if (seen) void settingsHooks.onSettingChange.emit({ key, ...seen });
        }
      },

      ...createSettingsBlobActions(set, get, { applyAdminPolicyPatch, applyVisualSettings }),

      // Folder icon methods
      // These map-valued preferences go through updateSetting so plugins see
      // them like any other preference change.
      setFolderIcon: (mailboxId: string, icon: string) => {
        get().updateSetting('folderIcons', { ...get().folderIcons, [mailboxId]: icon });
      },

      // Shared-calendar color override methods
      setSharedCalendarColor: (key: string, color: string) => {
        get().updateSetting('sharedCalendarColors', { ...get().sharedCalendarColors, [key]: color });
      },

      removeSharedCalendarColor: (key: string) => {
        const { [key]: _, ...rest } = get().sharedCalendarColors;
        get().updateSetting('sharedCalendarColors', rest);
      },

      // Trusted senders and trusted domains (@domain.example) methods
      addTrustedSender: (email: string) => {
        const emailAddress = normalizeTrustedSender(email);
        const current = get().trustedSenders;
        if (emailAddress && !current.includes(emailAddress)) {
          set({ trustedSenders: [...current, emailAddress] });
          void settingsHooks.onTrustedSenderChange.emit({ email: emailAddress, trusted: true });
        }
      },

      removeTrustedSender: (email: string) => {
        const emailAddress = normalizeTrustedSender(email);
        const current = get().trustedSenders;
        if (!emailAddress || !current.includes(emailAddress)) return;
        set({ trustedSenders: current.filter(e => e !== emailAddress) });
        void settingsHooks.onTrustedSenderChange.emit({ email: emailAddress, trusted: false });
      },

      isSenderTrusted: (email: string) => {
        const emailAddress = trustedSenderAddress(email);
        if (!emailAddress || emailAddress.startsWith('@')) return false;
        const domain = emailAddress.split('@')[1];
        return get().trustedSenders.some(entry => entry === emailAddress || entry === `@${domain}`);
      },

      // Keyword methods. Each edit makes the list the user's own, so an
      // admin default no longer replaces it (#1612).
      addKeyword: (keyword: KeywordDefinition) => {
        const current = get().emailKeywords;
        if (current.some(k => k.id === keyword.id)) return;
        set((state) => ({ emailKeywords: [...current, keyword], ...emailKeywordsChosenPatch(state) }));
      },

      updateKeyword: (id: string, updates: Partial<Omit<KeywordDefinition, 'id'>>) => {
        set((state) => ({
          emailKeywords: state.emailKeywords.map(k =>
            k.id === id ? { ...k, ...updates } : k
          ),
          ...emailKeywordsChosenPatch(state),
        }));
      },

      renameKeyword: (oldId: string, newKeyword: KeywordDefinition) => {
        set((state) => ({
          emailKeywords: state.emailKeywords.map(k =>
            k.id === oldId ? newKeyword : k
          ),
          ...emailKeywordsChosenPatch(state),
        }));
      },

      removeKeyword: (id: string) => {
        set((state) => ({ emailKeywords: state.emailKeywords.filter(k => k.id !== id), ...emailKeywordsChosenPatch(state) }));
      },

      reorderKeywords: (keywords: KeywordDefinition[]) => {
        set((state) => ({ emailKeywords: keywords, ...emailKeywordsChosenPatch(state) }));
      },

      // Sidebar Apps methods
      addSidebarApp: (app: SidebarApp) => {
        const current = get().sidebarApps;
        if (current.some(a => a.id === app.id)) return;
        get().updateSetting('sidebarApps', [...current, app]);
      },

      updateSidebarApp: (id: string, updates: Partial<Omit<SidebarApp, 'id'>>) => {
        get().updateSetting('sidebarApps', get().sidebarApps.map(a =>
          a.id === id ? { ...a, ...updates } : a
        ));
      },

      removeSidebarApp: (id: string) => {
        get().updateSetting('sidebarApps', get().sidebarApps.filter(a => a.id !== id));
      },

      reorderSidebarApps: (apps: SidebarApp[]) => {
        get().updateSetting('sidebarApps', apps);
      },

      ...createSettingsSyncActions(set, get, { applyAdminPolicyPatch, applyVisualSettings }),
      };
    }),
    {
      name: 'settings-storage',
      version: 18,
      migrate: migrateSettings,
      // Only the user's own settings are stored, never what a theme put over them.
      partialize: (state) => {
        const { ownLayout: _, themeLayerId: __, ...own } = ownSettings(state);
        return own as SettingsState;
      },
      merge: (stored, current) => layered({ ...ownSettings(current), ...(stored as Partial<SettingsState> | undefined) }),
      onRehydrateStorage: () => {
        return (state) => {
          if (state) {
            normalizeStoredSettings(state);
            normalizeOwnLayout(state, normalizeStoredSettings);
            applyAccessibility(state);
            applyDensity(state.density, state.interfaceLayout);
            applyInterfaceLayout(state.interfaceLayout, state.density);
          }
        };
      },
    }
  )
);

// Tag definitions change from the settings editor, from plugins (host-api
// writes the store directly) and from imports and server loads. Watching the
// list catches every path once instead of hooking each writer.
useSettingsStore.subscribe((state, prev) => {
  if (state.emailKeywords === prev.emailKeywords) return;
  if (JSON.stringify(state.emailKeywords) === JSON.stringify(prev.emailKeywords)) return;
  void settingsHooks.onKeywordChange.emit({ keywords: toKeywordViews(state.emailKeywords) });
});

// Initialize settings on load
if (typeof window !== 'undefined') {
  const store = useSettingsStore.getState();
  applyAccessibility(store);
  applyDensity(store.density, store.interfaceLayout);
  applyInterfaceLayout(store.interfaceLayout, store.density);

  const relayer = () => {
    if (!relayered(useSettingsStore.getState())) return;
    useSettingsStore.setState({});
    const { density, interfaceLayout } = useSettingsStore.getState();
    applyInterfaceLayout(interfaceLayout, density);
  };
  followThemeLayer(relayer, (id) => {
    const { [id]: gone, ...themeOverrides } = useSettingsStore.getState().themeOverrides;
    if (gone) useSettingsStore.setState({ themeOverrides });
  }, () => Object.keys(useSettingsStore.getState().themeOverrides));
  cacheLayer(store);
  useSettingsStore.subscribe((state, prev) => {
    if (state.ownLayout !== prev.ownLayout) cacheLayer(state);
  });

  // The service worker shows push notifications without this store, so it
  // reads the sound preference from its own Cache store (#1289). Whether they
  // show at all goes per login (NotificationActionsHost).
  const pushSound = (s: SettingsState) => s.emailNotificationsEnabled && s.emailNotificationSound && !s.doNotDisturb;
  let lastPushSound = pushSound(store);
  void writePushPreferences({ sound: lastPushSound });
  useSettingsStore.subscribe((state) => {
    const sound = pushSound(state);
    if (sound === lastPushSound) return;
    lastPushSound = sound;
    void writePushPreferences({ sound });
  });

  // Lite's own choice about Stalwart's spam headers, over config.json's.
  if (IS_LITE) {
    setStalwartSpamHeadersChoice(store.stalwartSpamHeaders);
    useSettingsStore.subscribe((state) => setStalwartSpamHeadersChoice(state.stalwartSpamHeaders));
  }

  // The policy arrives after this store has rehydrated (and again with the
  // full scope once signed in), so its defaults apply whenever it changes.
  usePolicyStore.subscribe((policyState, prev) => {
    if (policyState.policy === prev.policy) return;
    useSettingsStore.getState().applyAdminPolicy(prev.policy);
  });

  // Change times and the push to the server (stores/settings-sync).
  startSettingsSync(useSettingsStore);
}

/**
 * The message-list order to request for a folder with the given role (#718):
 * the configured levels when they apply to every folder or this is the Inbox,
 * chronological otherwise. Pass null for views without a folder role (tag
 * views, search) - those only pick the order up under the "all folders" scope.
 */
export function getMessageListOrderFor(role: string | null | undefined): SortLevel[] {
  const { messageListOrder, messageListOrderScope } = useSettingsStore.getState();
  return orderForMailbox(messageListOrder, messageListOrderScope, role);
}
