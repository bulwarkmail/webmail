/**
 * The settings an admin can preset (policy `defaults`) and lock with a value
 * (restriction `value` / `min`) on the Features and settings page, and the pure edits
 * the page makes to a policy, for Everyone or for one domain or group scope.
 *
 * Labels are the ones users see in their own settings, so the admin and the
 * user talk about the same thing: the admin panel shows the message labelKey
 * names, in the admin's language. lib/admin/__tests__/policy-settings.test.ts
 * checks the labels against locales/en/common.json and the defaults against
 * the settings store.
 */

import { DEFAULT_FEATURE_GATES, type AdminSidebarApp, type FeatureGates, type SettingRestriction, type SettingsPolicy } from './types';
import { RESTRICTION_KEYS } from './restriction-keys';
import { COMPOSE_FONTS } from '@/lib/compose-fonts';
import { MAPS_PROVIDER_NAMES, MAPS_PROVIDERS } from '@/lib/event-links';
import {
  ACCESSIBILITY_DEFAULTS,
  FONT_SIZES,
  MAIL_MIN_FONT_SIZES,
  MAIL_TEXT_SCALES,
  READ_ALOUD_RATES,
  TOAST_DURATIONS,
  UNLOCKABLE_SETTING_KEYS,
} from '@/lib/accessibility-settings';

export type PolicySettingValue = boolean | number | string;

/** One tag of `defaults.emailKeywords` (#1612). */
export interface PolicyKeyword {
  id: string;
  label: string;
  color: string;
}

/** What `policy.defaults` holds for a key: a plain value, or the tag list. */
export type PolicyDefaultValue = PolicySettingValue | PolicyKeyword[];

/** The tags new users start with; edited in their own block, never locked. */
export const TAGS_DEFAULT_KEY = 'emailKeywords';

export interface PolicySettingOption {
  value: PolicySettingValue;
  label: string;
  /**
   * The message the admin panel shows for `label`, and the values it takes.
   * Options without one are names or values that read the same in every
   * language (fonts, map services, sizes).
   */
  labelKey?: string;
  labelValues?: Record<string, string | number>;
}

export interface PresettableSetting {
  key: string;
  label: string;
  category: string;
  /** Sub-heading inside the category (the Accessibility page's sections). */
  group?: string;
  /** The message `group` is shown with. */
  groupKey?: string;
  type: 'boolean' | 'number' | 'enum' | 'text';
  options?: PolicySettingOption[];
  /** The build's default, what users get when nothing is preset. */
  defaultValue: PolicySettingValue;
  /** Where the label comes from in locales/<code>/common.json (checked by a test). */
  labelKey?: string;
}

const A = 'settings.accessibility';
const SYSTEM_ON_OFF: PolicySettingOption[] = [
  { value: 'system', label: 'System', labelKey: `${A}.system` },
  { value: 'on', label: 'On', labelKey: `${A}.on` },
  { value: 'off', label: 'Off', labelKey: `${A}.off` },
];
const FONT_SIZE_LABELS: Record<string, string> = {
  small: '87.5%', medium: '100%', large: '112.5%', 'x-large': '125%', 'xx-large': '150%', 'xxx-large': '175%', huge: '200%',
};
const COMPOSE_FONT_SIZES = ['14px', '16px', '18px', '20px', '24px', '32px'];

type Entry = Omit<PresettableSetting, 'category' | 'defaultValue'> & { defaultValue?: PolicySettingValue };

function group(name: string, groupKey: string, entries: Entry[]): PresettableSetting[] {
  return entries.map((entry) => ({
    category: 'Accessibility',
    group: name,
    groupKey,
    defaultValue: (ACCESSIBILITY_DEFAULTS as unknown as Record<string, PolicySettingValue>)[entry.key],
    ...entry,
  } as PresettableSetting));
}

/**
 * Every option on Settings > Accessibility that is the accessibility
 * page's own (ACCESSIBILITY_KEYS plus text size), and Confirm before
 * sending, which lives there too. In the order and sections users see.
 */
export const ACCESSIBILITY_POLICY_SETTINGS: readonly PresettableSetting[] = [
  ...group('Accessibility button', 'admin.restrictions.group_accessibility_button', [
    { key: 'showAccessibilityButton', label: 'Accessibility button in the navigation bar', type: 'boolean', labelKey: `${A}.quick_button.label` },
  ]),
  ...group('Text and reading', `${A}.sections.text`, [
    {
      key: 'fontSize', label: 'Text size', type: 'enum', labelKey: `${A}.text_size.label`, defaultValue: 'medium',
      options: FONT_SIZES.map((size) => ({ value: size, label: FONT_SIZE_LABELS[size], labelKey: `${A}.text_size.${size}` })),
    },
    {
      key: 'appFont', label: 'Font', type: 'enum', labelKey: `${A}.font.label`,
      options: [
        { value: 'default', label: 'Theme font', labelKey: `${A}.font.default` },
        { value: 'atkinson', label: 'Atkinson Hyperlegible' },
        { value: 'lexend', label: 'Lexend' },
        { value: 'opendyslexic', label: 'OpenDyslexic' },
      ],
    },
    {
      key: 'lineSpacing', label: 'Line spacing', type: 'enum', labelKey: `${A}.line_spacing.label`,
      options: [
        { value: 'normal', label: 'Normal', labelKey: `${A}.spacing.normal` },
        { value: 'relaxed', label: 'More', labelKey: `${A}.spacing.relaxed` },
        { value: 'loose', label: 'Most', labelKey: `${A}.spacing.loose` },
      ],
    },
    {
      key: 'letterSpacing', label: 'Letter spacing', type: 'enum', labelKey: `${A}.letter_spacing.label`,
      options: [
        { value: 'normal', label: 'Normal', labelKey: `${A}.spacing.normal` },
        { value: 'wide', label: 'Wide', labelKey: `${A}.spacing.wide` },
        { value: 'wider', label: 'Wider', labelKey: `${A}.spacing.wider` },
      ],
    },
    {
      key: 'wordSpacing', label: 'Word spacing', type: 'enum', labelKey: `${A}.word_spacing.label`,
      options: [{ value: 'normal', label: 'Normal', labelKey: `${A}.spacing.normal` }, { value: 'wide', label: 'Wide', labelKey: `${A}.spacing.wide` }],
    },
    {
      key: 'paragraphSpacing', label: 'Paragraph spacing', type: 'enum', labelKey: `${A}.paragraph_spacing.label`,
      options: [{ value: 'normal', label: 'Normal', labelKey: `${A}.spacing.normal` }, { value: 'wide', label: 'Wide', labelKey: `${A}.spacing.wide` }],
    },
    {
      key: 'readingWidth', label: 'Reading width', type: 'enum', labelKey: `${A}.reading_width.label`,
      options: [
        { value: 'full', label: 'Full width', labelKey: `${A}.reading_width.full` },
        { value: 'centered', label: 'Centered', labelKey: `${A}.reading_width.centered` },
        { value: 'comfortable', label: 'About 80 characters', labelKey: `${A}.reading_width.comfortable` },
      ],
    },
    { key: 'readingMask', label: 'Reading mask', type: 'boolean', labelKey: `${A}.reading_mask.label` },
  ]),
  ...group('Colour and contrast', `${A}.sections.contrast`, [
    {
      key: 'contrast', label: 'Contrast', type: 'enum', labelKey: `${A}.contrast.label`,
      options: [
        { value: 'system', label: 'System', labelKey: `${A}.system` },
        { value: 'more', label: 'More', labelKey: `${A}.contrast.more` },
        { value: 'normal', label: 'Normal', labelKey: `${A}.contrast.normal` },
      ],
    },
    { key: 'reduceTransparency', label: 'Reduce transparency', type: 'enum', options: SYSTEM_ON_OFF, labelKey: `${A}.transparency.label` },
    { key: 'underlineLinks', label: 'Underline links', type: 'boolean', labelKey: `${A}.underline_links.label` },
    { key: 'showColorNames', label: 'Show names next to colours', type: 'boolean', labelKey: `${A}.color_names.label` },
    { key: 'colorBlindPalette', label: 'Colour-blind-safe colours', type: 'boolean', labelKey: `${A}.cvd_palette.label` },
  ]),
  ...group('Motion', `${A}.sections.motion`, [
    { key: 'reduceMotion', label: 'Reduce motion', type: 'enum', options: SYSTEM_ON_OFF, labelKey: `${A}.reduce_motion.label` },
    { key: 'pauseAnimatedImages', label: 'Pause animated images', type: 'enum', options: SYSTEM_ON_OFF, labelKey: `${A}.pause_images.label` },
  ]),
  ...group('Keyboard and focus', `${A}.sections.keyboard`, [
    { key: 'singleKeyShortcuts', label: 'Single-key shortcuts', type: 'boolean', labelKey: `${A}.single_key_shortcuts.label` },
    {
      key: 'focusRing', label: 'Focus outline', type: 'enum', labelKey: `${A}.focus_ring.label`,
      options: [
        { value: 'off', label: 'Off', labelKey: `${A}.focus_ring.off` },
        { value: 'normal', label: 'Normal', labelKey: `${A}.focus_ring.normal` },
        { value: 'thick', label: 'Thick', labelKey: `${A}.focus_ring.thick` },
        { value: 'extra', label: 'Extra thick', labelKey: `${A}.focus_ring.extra` },
      ],
    },
    { key: 'focusAlwaysVisible', label: 'Always show focus', type: 'boolean', labelKey: `${A}.focus_always.label` },
  ]),
  ...group('Pointer and touch', `${A}.sections.pointer`, [
    { key: 'largeTargets', label: 'Large targets', type: 'enum', options: SYSTEM_ON_OFF, labelKey: `${A}.large_targets.label` },
    { key: 'largeCursor', label: 'Large mouse pointer', type: 'boolean', labelKey: `${A}.large_cursor.label` },
    { key: 'openOnHover', label: 'Open on hover', type: 'boolean', labelKey: `${A}.open_on_hover.label` },
    { key: 'showRowActionButton', label: 'Actions button on each message', type: 'boolean', labelKey: `${A}.row_action_button.label` },
    { key: 'nativeScrollbars', label: 'Wider scrollbars', type: 'boolean', labelKey: `${A}.native_scrollbars.label` },
  ]),
  ...group('Mail', `${A}.sections.mail`, [
    {
      key: 'mailViewMode', label: 'Show messages as', type: 'enum', labelKey: `${A}.mail_view.label`,
      options: [{ value: 'html', label: 'Formatted', labelKey: `${A}.mail_view.html` }, { value: 'plain', label: 'Plain text', labelKey: `${A}.mail_view.plain` }],
    },
    {
      key: 'mailTextScale', label: 'Message text size', type: 'enum', labelKey: `${A}.mail_text_size.label`,
      options: MAIL_TEXT_SCALES.map((scale) => (scale === 0
        ? { value: scale, label: 'Same as the app', labelKey: `${A}.mail_text_size.follow` }
        : { value: scale, label: `${Math.round(scale * 100)} %`, labelKey: 'admin.restrictions.option_percent', labelValues: { percent: Math.round(scale * 100) } })),
    },
    {
      key: 'mailMinFontSize', label: 'Smallest text in messages', type: 'enum', labelKey: `${A}.mail_min_font_size.label`,
      options: MAIL_MIN_FONT_SIZES.map((size) => (size === 0
        ? { value: size, label: 'No minimum', labelKey: `${A}.mail_min_font_size.none` }
        : { value: size, label: `${size} px`, labelKey: `${A}.mail_min_font_size.px`, labelValues: { size } })),
    },
    {
      key: 'mailOverrideStyles', label: 'Use my font and colours in messages', type: 'enum', labelKey: `${A}.mail_override.label`,
      options: [
        { value: 'never', label: 'Never', labelKey: `${A}.mail_override.never` },
        { value: 'high-contrast', label: 'With more contrast', labelKey: `${A}.mail_override.high_contrast` },
        { value: 'always', label: 'Always', labelKey: `${A}.mail_override.always` },
      ],
    },
    { key: 'mailFitWidth', label: 'Fit wide messages to the window', type: 'boolean', labelKey: `${A}.mail_fit_width.label` },
    {
      key: 'readAloudRate', label: 'Read aloud speed', type: 'enum', labelKey: `${A}.read_aloud_rate.label`,
      options: READ_ALOUD_RATES.map((rate) => ({ value: rate, label: `${rate}×` })),
    },
    { key: 'readAloudVoice', label: 'Read aloud voice', type: 'text', labelKey: `${A}.read_aloud_voice.label` },
    {
      key: 'composeFontFamily', label: 'Font for new messages', type: 'enum', labelKey: `${A}.compose_font.label`,
      options: [
        { value: '', label: 'Default', labelKey: `${A}.compose_font.default` },
        { value: 'sans-serif', label: 'Sans serif', labelKey: `${A}.compose_font.sans` },
        { value: 'serif', label: 'Serif', labelKey: `${A}.compose_font.serif` },
        { value: 'monospace', label: 'Monospace', labelKey: `${A}.compose_font.mono` },
        ...COMPOSE_FONTS.map(({ name, stack }) => ({ value: stack, label: name })),
      ],
    },
    {
      key: 'composeFontSize', label: 'Text size for new messages', type: 'enum', labelKey: `${A}.compose_size.label`,
      options: [{ value: '', label: 'Default', labelKey: `${A}.compose_size.default` }, ...COMPOSE_FONT_SIZES.map((size) => ({ value: size, label: size }))],
    },
  ]),
  ...group('Timing and mistakes', `${A}.sections.timing`, [
    {
      key: 'toastDuration', label: 'Notification duration', type: 'enum', labelKey: `${A}.toast_duration.label`,
      options: TOAST_DURATIONS.map((seconds) => (seconds === 0
        ? { value: seconds, label: 'Until I close them', labelKey: `${A}.toast_duration.until_closed` }
        : { value: seconds, label: `${seconds} seconds`, labelKey: `${A}.toast_duration.seconds`, labelValues: { seconds } })),
    },
    { key: 'sendConfirmation', label: 'Confirm before sending', type: 'boolean', labelKey: `${A}.confirm_send.label`, defaultValue: false },
    { key: 'confirmDelete', label: 'Confirm before deleting', type: 'boolean', labelKey: `${A}.confirm_delete.label` },
    { key: 'confirmArchive', label: 'Confirm before archiving', type: 'boolean', labelKey: `${A}.confirm_archive.label` },
  ]),
  ...group('Alerts and distractions', `${A}.sections.alerts`, [
    { key: 'visualAlerts', label: 'Visual alerts', type: 'boolean', labelKey: `${A}.visual_alerts.label` },
    {
      key: 'unreadCountStyle', label: 'Unread counts', type: 'enum', labelKey: `${A}.unread_counts.label`,
      options: [
        { value: 'count', label: 'Number', labelKey: `${A}.unread_counts.count` },
        { value: 'dot', label: 'Dot', labelKey: `${A}.unread_counts.dot` },
        { value: 'hidden', label: 'Hidden', labelKey: `${A}.unread_counts.hidden` },
      ],
    },
    { key: 'doNotDisturb', label: 'Do not disturb', type: 'boolean', labelKey: `${A}.do_not_disturb.label` },
  ]),
  ...group('Screen readers', `${A}.sections.screen_readers`, [
    { key: 'announceNewMail', label: 'Announce new mail', type: 'boolean', labelKey: `${A}.announce_new_mail.label` },
    { key: 'announceRowPreview', label: 'Read the preview in the list', type: 'boolean', labelKey: `${A}.announce_preview.label` },
    { key: 'simpleMode', label: 'Simple mode', type: 'boolean', labelKey: `${A}.simple_mode.label` },
    { key: 'simpleModePagedList', label: 'Page through the message list', type: 'boolean', labelKey: `${A}.simple_mode_paged.label` },
  ]),
];

/**
 * The words users see for the values of the other locks, so the admin panel
 * shows "Move to Trash" or "Reply all" where the policy stores "trash" or
 * "replyAll", and numbers with a meaning get a name.
 */
const MARK_READ = 'settings.email_behavior.mark_read';
const SEARCH_SCOPE = 'settings.email_behavior.search_default_scope';
const AP = 'settings.appearance';
const EB = 'settings.email_behavior';
const RESTRICTION_KEY_OPTIONS: Record<string, PolicySettingOption[]> = {
  markAsReadDelay: [
    { value: 0, label: 'Instantly', labelKey: `${MARK_READ}.instant` },
    { value: 3000, label: 'After 3 seconds', labelKey: `${MARK_READ}.delay_3s` },
    { value: 5000, label: 'After 5 seconds', labelKey: `${MARK_READ}.delay_5s` },
    { value: -1, label: 'Never', labelKey: `${MARK_READ}.never` },
  ],
  searchDefaultScope: [
    { value: 'all', label: 'All folders except Spam and Trash', labelKey: `${SEARCH_SCOPE}.all` },
    { value: 'folder', label: 'The open folder', labelKey: `${SEARCH_SCOPE}.folder` },
  ],
  mapsProvider: MAPS_PROVIDERS.map((value) => ({ value, label: MAPS_PROVIDER_NAMES[value] })),
  density: [
    { value: 'extra-compact', label: 'Extra compact', labelKey: `${AP}.list_density.extra_compact` },
    { value: 'compact', label: 'Compact', labelKey: `${AP}.list_density.compact` },
    { value: 'regular', label: 'Regular', labelKey: `${AP}.list_density.regular` },
    { value: 'regular-no-avatars', label: 'Regular without avatars', labelKey: `${AP}.list_density.regular_no_avatars` },
    { value: 'comfortable', label: 'Comfortable', labelKey: `${AP}.list_density.comfortable` },
  ],
  interfaceLayout: [
    { value: 'default', label: 'Default', labelKey: `${AP}.interface_layout.default` },
    { value: 'mountain-view', label: 'Full width', labelKey: `${AP}.interface_layout.mountain_view` },
  ],
  messageDoubleClick: [
    { value: 'reading-pane', label: 'Open in reading pane', labelKey: `${EB}.message_double_click.reading_pane` },
    { value: 'new-window', label: 'Open in a new window', labelKey: `${EB}.message_double_click.new_window` },
  ],
  attachmentPreviewIn: [
    { value: 'window', label: 'Over the whole window', labelKey: `${EB}.attachment_preview_in.window` },
    { value: 'mail-area', label: 'In the mail area', labelKey: `${EB}.attachment_preview_in.mail_area` },
  ],
  deleteAction: [
    { value: 'trash', label: 'Move to Trash', labelKey: `${EB}.delete_action.trash` },
    { value: 'trash-and-read', label: 'Move to Trash and mark as read', labelKey: `${EB}.delete_action.trash_and_read` },
    { value: 'permanent', label: 'Delete permanently', labelKey: `${EB}.delete_action.permanent` },
  ],
  emptyFolderAction: [
    { value: 'default', label: 'Same as delete action', labelKey: `${EB}.empty_folder_action.default` },
    { value: 'trash', label: 'Move to Trash', labelKey: `${EB}.empty_folder_action.trash` },
    { value: 'permanent', label: 'Delete for good', labelKey: `${EB}.empty_folder_action.permanent` },
  ],
  mailLayout: [
    { value: 'split', label: 'Split pane', labelKey: `${EB}.mail_layout.split` },
    { value: 'focus', label: 'Focused list', labelKey: `${EB}.mail_layout.focus` },
    { value: 'horizontal', label: 'Reading pane at bottom', labelKey: `${EB}.mail_layout.horizontal` },
    { value: 'wide', label: 'Reading pane at bottom, full width', labelKey: `${EB}.mail_layout.wide` },
  ],
  externalContentPolicy: [
    { value: 'allow', label: 'Always allow', labelKey: `${EB}.external_content.allow` },
    { value: 'block', label: 'Always block', labelKey: `${EB}.external_content.block` },
    { value: 'ask', label: 'Always ask', labelKey: `${EB}.external_content.ask` },
  ],
  defaultReplyMode: [
    { value: 'reply', label: 'Reply', labelKey: 'email_viewer.reply' },
    { value: 'replyAll', label: 'Reply all', labelKey: 'email_viewer.reply_all' },
  ],
  replyIdentityMatch: [
    { value: 'exact', label: 'Exact address only', labelKey: `${EB}.reply_identity_match.exact` },
    { value: 'domain', label: 'Any address on my domains', labelKey: `${EB}.reply_identity_match.domain` },
  ],
  // The levels the Delegates dialog offers, named as it names them.
  sharingRights: [
    { value: 'read', label: 'Read', labelKey: 'delegates.rights_read' },
    { value: 'write', label: 'Read and write', labelKey: 'delegates.rights_write' },
  ],
};

const accessibilityKeys = new Set(ACCESSIBILITY_POLICY_SETTINGS.map((s) => s.key));

/**
 * Everything the defaults editor lists: the Accessibility options, then the
 * other settings of the User policy page's lock list, by category.
 */
export const PRESETTABLE_SETTINGS: readonly PresettableSetting[] = [
  ...ACCESSIBILITY_POLICY_SETTINGS,
  ...RESTRICTION_KEYS
    .filter((def) => def.page === 'policy' && !accessibilityKeys.has(def.key) && def.defaultValue !== undefined)
    .map((def): PresettableSetting => {
      const options = RESTRICTION_KEY_OPTIONS[def.key];
      return {
        key: def.key,
        label: def.label,
        labelKey: def.labelKey,
        category: def.category,
        type: options ? 'enum' : def.type === 'enum' ? 'text' : def.type,
        options,
        defaultValue: def.defaultValue as PolicySettingValue,
      };
    }),
];

const BY_KEY = new Map(PRESETTABLE_SETTINGS.map((s) => [s.key, s]));

export function presettableSetting(key: string): PresettableSetting | undefined {
  return BY_KEY.get(key);
}

/** `value` as one of the choices of `key`, with the words the admin panel shows for it. */
export function settingOption(key: string, value: unknown): PolicySettingOption | undefined {
  return (presettableSetting(key)?.options ?? RESTRICTION_KEY_OPTIONS[key])?.find((option) => option.value === value);
}

/**
 * Whether the admin panel offers a lock for `key`. Text size, contrast,
 * motion, fonts and the reading aids can only be preset.
 */
export function isLockableSetting(key: string): boolean {
  return !UNLOCKABLE_SETTING_KEYS.has(key);
}

/**
 * Turns what the admin typed for a setting the editor has no input for into
 * a policy value: true/false, a number, or the text as it is.
 */
export function parseFreeSettingValue(text: string): PolicySettingValue {
  const trimmed = text.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed !== '' && Number.isFinite(Number(trimmed))) return Number(trimmed);
  return text;
}

// ---------------------------------------------------------------------------
// Edits at a scope. '' is Everyone (the global policy); any other id is one
// of policy.scopes. A scope value replaces Everyone's per key; removing it
// in a scope means "use Everyone's" again.
// ---------------------------------------------------------------------------

export const EVERYONE_SCOPE = '';

export interface ScopedValue<T> {
  /** What applies at the scope: its own value, or Everyone's. */
  value: T;
  /** The scope sets it itself (always true for Everyone when set at all). */
  own: boolean;
  /** Everyone's value. */
  everyone: T;
}

function clonePolicy(policy: SettingsPolicy): SettingsPolicy {
  return JSON.parse(JSON.stringify(policy)) as SettingsPolicy;
}

function scopeOf(policy: SettingsPolicy, scopeId: string) {
  return scopeId === EVERYONE_SCOPE ? null : (policy.scopes ?? []).find((s) => s.id === scopeId) ?? null;
}

export const hasOwn = (obj: unknown, key: string) => !!obj && Object.hasOwn(obj, key);

export function restrictionAt(policy: SettingsPolicy, scopeId: string, key: string): ScopedValue<SettingRestriction | undefined> {
  const everyone = policy.restrictions?.[key];
  const scope = scopeOf(policy, scopeId);
  if (!scope) return { value: everyone, own: everyone !== undefined, everyone };
  const restrictions = scope.policy.restrictions;
  return hasOwn(restrictions, key)
    ? { value: restrictions![key], own: true, everyone }
    : { value: everyone, own: false, everyone };
}

function isEmptyRestriction(r: SettingRestriction | undefined): boolean {
  return !r || (!r.locked && !r.hidden && !r.allowedValues?.length && r.min === undefined && r.max === undefined);
}

/**
 * The policy with `key`'s restriction set at the scope. `undefined` removes
 * it (in a scope: back to Everyone's); an empty restriction in a scope is
 * kept as `{}`, which unlocks what Everyone locks. A restriction that is no
 * longer locked drops its value, so an old value can't come back with the
 * next lock.
 */
export function withRestrictionAt(
  policy: SettingsPolicy,
  scopeId: string,
  key: string,
  restriction: SettingRestriction | undefined,
): SettingsPolicy {
  const next = clonePolicy(policy);
  let value = restriction ? { ...restriction } : undefined;
  if (value && !value.locked) {
    delete value.locked;
    delete value.value;
  }
  if (value && !value.hidden) delete value.hidden;
  if (value && value.min === undefined) delete value.min;
  const empty = isEmptyRestriction(value);
  if (empty && value) value = {};
  const scope = scopeOf(next, scopeId);
  if (!scope) {
    next.restrictions = { ...(next.restrictions ?? {}) };
    if (!value || empty) delete next.restrictions[key];
    else next.restrictions[key] = value;
    return next;
  }
  const restrictions = (scope.policy.restrictions ??= {});
  if (value === undefined) delete restrictions[key];
  else restrictions[key] = value;
  return next;
}

/** Whether a feature is on at the scope: its own value, or Everyone's. */
export function featureAt(policy: SettingsPolicy, scopeId: string, key: keyof FeatureGates): ScopedValue<boolean> {
  const everyone = policy.features?.[key] ?? DEFAULT_FEATURE_GATES[key];
  const scope = scopeOf(policy, scopeId);
  if (!scope) return { value: everyone, own: true, everyone };
  const features = scope.policy.features;
  return hasOwn(features, key)
    ? { value: features![key] as boolean, own: true, everyone }
    : { value: everyone, own: false, everyone };
}

/** The policy with `key` on or off at the scope; `undefined` in a scope means Everyone's again. */
export function withFeatureAt(policy: SettingsPolicy, scopeId: string, key: keyof FeatureGates, value: boolean | undefined): SettingsPolicy {
  const next = clonePolicy(policy);
  const scope = scopeOf(next, scopeId);
  if (!scope) {
    next.features = { ...next.features, [key]: value ?? DEFAULT_FEATURE_GATES[key] };
    return next;
  }
  const features = (scope.policy.features ??= {});
  if (value === undefined) delete features[key];
  else features[key] = value;
  return next;
}

export function defaultAt(policy: SettingsPolicy, scopeId: string, key: string): ScopedValue<unknown> {
  const everyone = hasOwn(policy.defaults, key) ? policy.defaults[key] : undefined;
  const scope = scopeOf(policy, scopeId);
  if (!scope) return { value: everyone, own: everyone !== undefined, everyone };
  const defaults = scope.policy.defaults;
  return hasOwn(defaults, key)
    ? { value: defaults![key], own: true, everyone }
    : { value: everyone, own: false, everyone };
}

/** The policy with `key` preset to `value` at the scope; `undefined` removes the preset. */
export function withDefaultAt(policy: SettingsPolicy, scopeId: string, key: string, value: PolicyDefaultValue | undefined): SettingsPolicy {
  const next = clonePolicy(policy);
  const scope = scopeOf(next, scopeId);
  const target = scope ? (scope.policy.defaults ??= {}) : (next.defaults = { ...(next.defaults ?? {}) });
  if (value === undefined) delete target[key];
  else target[key] = value;
  return next;
}

/**
 * The default sidebar apps at the scope (#1806): its own list, which
 * replaces Everyone's, or Everyone's.
 */
export function sidebarAppsAt(policy: SettingsPolicy, scopeId: string): ScopedValue<AdminSidebarApp[]> {
  const everyone = policy.defaultSidebarApps ?? [];
  const own = scopeOf(policy, scopeId)?.policy.defaultSidebarApps;
  if (scopeId === EVERYONE_SCOPE) return { value: everyone, own: true, everyone };
  return own ? { value: own, own: true, everyone } : { value: everyone, own: false, everyone };
}

/** The policy with the scope's default sidebar apps set; `undefined` in a scope means Everyone's again. */
export function withSidebarAppsAt(policy: SettingsPolicy, scopeId: string, apps: AdminSidebarApp[] | undefined): SettingsPolicy {
  const next = clonePolicy(policy);
  const scope = scopeOf(next, scopeId);
  if (!scope) {
    next.defaultSidebarApps = apps ?? [];
    return next;
  }
  if (apps === undefined) delete scope.policy.defaultSidebarApps;
  else scope.policy.defaultSidebarApps = apps;
  return next;
}

/** Keys preset at the scope (its own, not Everyone's) that the editor has no row or block for. */
export function otherDefaultKeys(policy: SettingsPolicy, scopeId: string): string[] {
  const scope = scopeOf(policy, scopeId);
  const defaults = scope ? scope.policy.defaults ?? {} : policy.defaults ?? {};
  return Object.keys(defaults).filter((key) => !BY_KEY.has(key) && key !== TAGS_DEFAULT_KEY);
}

/**
 * What users get for `key` at the scope when nothing else applies: the
 * preset (the scope's or Everyone's), else the build default.
 */
export function effectiveDefault(policy: SettingsPolicy, scopeId: string, key: string): unknown {
  const preset = defaultAt(policy, scopeId, key).value;
  return preset !== undefined ? preset : presettableSetting(key)?.defaultValue;
}
