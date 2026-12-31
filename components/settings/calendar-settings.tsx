"use client";

import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { useCalendarStore } from '@/stores/calendar-store';
import type { CalendarViewMode } from '@/stores/calendar/types';
import { useSettingsStore } from '@/stores/settings-store';
import type { MonthTimedEventStyle } from '@/stores/settings-state';
import { usePolicyStore } from '@/stores/policy-store';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { useContactStore } from '@/stores/contact-store';
import { isAddressBookIncludedInBirthdays, resolveBirthdayLogin } from '@/lib/birthday-address-books';
import { withLoginChoice } from '@/lib/login-choices';
import { toast } from '@/stores/toast-store';
import { SettingsSection, SettingItem, Select, ToggleSwitch } from './settings-section';
import { cn } from '@/lib/cn';
import { formatDisplayHour } from '@/lib/calendar-display-range';
import { FreeBusyShareSetting } from './free-busy-share-setting';
import { EVENT_LENGTHS, type EventLength } from '@/lib/calendar-event-length';
import { MAPS_PROVIDER_NAMES, MAPS_PROVIDERS, type MapsProvider } from '@/lib/event-links';
import { useCollectionNames } from '@/hooks/use-collection-names';
import { useNoThirdPartyTraffic } from '@/hooks/use-third-party-mode';
import { shownErrorText } from "@/lib/error-message";

// Indexed by Date.getDay(), which is how calendarWorkingDays stores days.
const DAY_KEYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
const DAY_SHORT_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

export function CalendarSettings() {
  const t = useTranslations('calendar.settings');
  const tViews = useTranslations('calendar.views');
  const tDays = useTranslations('calendar.days');
  const shownName = useCollectionNames();

  const { viewMode, setViewMode, participantIdentities, fetchParticipantIdentities, setDefaultParticipantIdentity } = useCalendarStore();
  const client = useAuthStore((s) => s.client);
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const addressBooks = useContactStore((s) => s.addressBooks);
  const fetchAddressBooks = useContactStore((s) => s.fetchAddressBooks);

  // ParticipantIdentity list (draft-ietf-jmap-calendars §6): which of the
  // user's addresses organises new invitations. Loaded here because the
  // settings page can open before the calendar app ever did.
  useEffect(() => {
    if (client && participantIdentities.length === 0) {
      void fetchParticipantIdentities(client);
    }
  }, [client, participantIdentities.length, fetchParticipantIdentities]);

  useEffect(() => {
    if (client?.supportsContacts?.() && addressBooks.length === 0) {
      void fetchAddressBooks(client);
    }
  }, [client, addressBooks.length, fetchAddressBooks]);

  const birthdayLogin = resolveBirthdayLogin(activeAccountId, client);
  const defaultIdentityId = participantIdentities.find((i) => i.isDefault)?.id ?? participantIdentities[0]?.id ?? '';
  const {
    showTimeInMonthView,
    calendarTintedEvents,
    calendarMonthTimedEvents,
    showWeekNumbers,
    calendarFreeScroll,
    enableCalendarTasks,
    showTasksOnCalendar,
    showTasksApp,
    showClearAllEvents,
    showBirthdayCalendar,
    birthdayAddressBooks,
    calendarHoverPreview,
    mapsProvider,
    defaultEventLength,
    calendarLimitHours,
    calendarDayStartHour,
    calendarDayEndHour,
    calendarHideNonWorkingDays,
    calendarWorkingDays,
    calendarInvitationParsingEnabled,
    timeFormat,
    firstDayOfWeek,
    updateSetting,
  } = useSettingsStore();
  const { isFeatureEnabled, isSettingLocked, isSettingHidden } = usePolicyStore();
  // No maps link at all while third-party traffic is off (#903).
  const offerMapsProvider = !useNoThirdPartyTraffic() && !isSettingHidden('mapsProvider');

  // Visible hours (#1164). The end list only offers hours after the start,
  // and moving the start past the end pushes the end along.
  const hourOptions = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => {
      const hour = from + i;
      return { value: String(hour), label: formatDisplayHour(hour, timeFormat) };
    });
  const setStartHour = (hour: number) => {
    updateSetting('calendarDayStartHour', hour);
    if (calendarDayEndHour <= hour) updateSetting('calendarDayEndHour', hour + 1);
  };
  // One row sets both hours: a lock or hide on either holds the whole row.
  const visibleHoursLocked = isSettingLocked('calendarDayStartHour') || isSettingLocked('calendarDayEndHour');
  const visibleHoursHidden = isSettingHidden('calendarDayStartHour') || isSettingHidden('calendarDayEndHour');

  // Working days in the order the user's week runs.
  const weekOrder = Array.from({ length: 7 }, (_, i) => (firstDayOfWeek + i) % 7);
  const workingDays = Array.isArray(calendarWorkingDays) ? calendarWorkingDays : [];
  const toggleWorkingDay = (day: number) => {
    const current = new Set(workingDays);
    if (current.has(day)) {
      // The week view needs at least one day to show.
      if (current.size === 1) return;
      current.delete(day);
    } else {
      current.add(day);
    }
    updateSetting('calendarWorkingDays', [...current].sort((a, b) => a - b));
  };

  return (
    <SettingsSection id="calendar" title={t('title')}>
      <SettingItem label={t('default_view')}>
        <Select
          value={viewMode}
          onChange={(value) => setViewMode(value as CalendarViewMode)}
          options={[
            { value: 'month', label: tViews('month') },
            { value: 'week', label: tViews('week') },
            { value: 'day', label: tViews('day') },
            { value: 'agenda', label: tViews('agenda') },
          ]}
        />
      </SettingItem>

      {!isSettingHidden('defaultEventLength') && (
      <SettingItem
        label={t('default_event_length')}
        description={t('default_event_length_desc')}
        locked={isSettingLocked('defaultEventLength')}
      >
        <Select
          value={String(defaultEventLength)}
          onChange={(value) => updateSetting('defaultEventLength', Number(value) as EventLength)}
          options={EVENT_LENGTHS.map((minutes) => ({
            value: String(minutes),
            label: minutes < 60 ? t('event_length_minutes', { minutes }) : t('event_length_hours', { hours: minutes / 60 }),
          }))}
        />
      </SettingItem>
      )}

      {client && participantIdentities.length > 1 && (
        <SettingItem
          label={t('organizer_identity')}
          description={t('organizer_identity_desc')}
        >
          <Select
            value={defaultIdentityId}
            onChange={(value) => {
              setDefaultParticipantIdentity(client, value).catch((err) => {
                toast.error(shownErrorText(err, t('organizer_identity_failed')));
              });
            }}
            options={participantIdentities.map((i) => {
              const address = i.calendarAddress.replace(/^mailto:/i, '');
              return { value: i.id, label: i.name && i.name !== address ? `${i.name} <${address}>` : address };
            })}
          />
        </SettingItem>
      )}

      {/* Not a notification: whether .ics attachments get calendar actions. Was under Notifications. */}
      {!isSettingHidden('calendarInvitationParsingEnabled') && (
      <SettingItem
        label={t('invitation_parsing')}
        description={t('invitation_parsing_desc')}
        locked={isSettingLocked('calendarInvitationParsingEnabled')}
      >
        <ToggleSwitch
          checked={calendarInvitationParsingEnabled}
          onChange={(checked) => updateSetting('calendarInvitationParsingEnabled', checked)}
        />
      </SettingItem>
      )}

      {!isSettingHidden('showTimeInMonthView') && (
      <SettingItem
        label={t('show_time_in_month_view')}
        description={t('show_time_in_month_view_desc')}
        locked={isSettingLocked('showTimeInMonthView')}
      >
        <ToggleSwitch
          checked={showTimeInMonthView}
          onChange={(checked) => updateSetting('showTimeInMonthView', checked)}
        />
      </SettingItem>
      )}

      {!isSettingHidden('calendarTintedEvents') && (
      <SettingItem
        label={t('tinted_events')}
        description={t('tinted_events_desc')}
        locked={isSettingLocked('calendarTintedEvents')}
      >
        <ToggleSwitch
          checked={calendarTintedEvents}
          onChange={(checked) => updateSetting('calendarTintedEvents', checked)}
        />
      </SettingItem>
      )}

      {!isSettingHidden('calendarMonthTimedEvents') && (
      <SettingItem
        label={t('month_timed_events')}
        description={t('month_timed_events_desc')}
        locked={isSettingLocked('calendarMonthTimedEvents')}
      >
        <Select
          value={calendarMonthTimedEvents}
          onChange={(value) => updateSetting('calendarMonthTimedEvents', value as MonthTimedEventStyle)}
          options={[
            { value: 'bar', label: t('month_timed_events_bar') },
            { value: 'text', label: t('month_timed_events_text') },
            { value: 'dot', label: t('month_timed_events_dot') },
          ]}
        />
      </SettingItem>
      )}

      {!isSettingHidden('showWeekNumbers') && (
      <SettingItem
        label={t('show_week_numbers')}
        description={t('show_week_numbers_desc')}
        locked={isSettingLocked('showWeekNumbers')}
      >
        <ToggleSwitch
          checked={showWeekNumbers}
          onChange={(checked) => updateSetting('showWeekNumbers', checked)}
        />
      </SettingItem>
      )}

      {!isSettingHidden('calendarLimitHours') && (
      <SettingItem
        label={t('limit_hours')}
        description={t('limit_hours_desc')}
        locked={isSettingLocked('calendarLimitHours')}
      >
        <ToggleSwitch
          checked={calendarLimitHours}
          onChange={(checked) => updateSetting('calendarLimitHours', checked)}
        />
      </SettingItem>
      )}

      {calendarLimitHours && !visibleHoursHidden && (
        <SettingItem label={t('visible_hours')} locked={visibleHoursLocked}>
          <div className="flex items-center gap-2">
            <Select
              value={String(calendarDayStartHour)}
              onChange={(value) => setStartHour(parseInt(value, 10))}
              options={hourOptions(0, 23)}
              ariaLabel={t('visible_hours_start')}
            />
            <span className="text-muted-foreground">–</span>
            <Select
              value={String(calendarDayEndHour)}
              onChange={(value) => updateSetting('calendarDayEndHour', parseInt(value, 10))}
              options={hourOptions(Math.min(23, calendarDayStartHour) + 1, 24)}
              ariaLabel={t('visible_hours_end')}
            />
          </div>
        </SettingItem>
      )}

      {!isSettingHidden('calendarHideNonWorkingDays') && (
      <SettingItem
        label={t('hide_non_working_days')}
        description={t('hide_non_working_days_desc')}
        locked={isSettingLocked('calendarHideNonWorkingDays')}
      >
        <ToggleSwitch
          checked={calendarHideNonWorkingDays}
          onChange={(checked) => updateSetting('calendarHideNonWorkingDays', checked)}
        />
      </SettingItem>
      )}

      {calendarHideNonWorkingDays && !isSettingHidden('calendarWorkingDays') && (
        <SettingItem label={t('working_days')} locked={isSettingLocked('calendarWorkingDays')}>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('working_days')}>
            {weekOrder.map((day) => {
              const selected = workingDays.includes(day);
              return (
                <button
                  key={day}
                  type="button"
                  aria-pressed={selected}
                  aria-label={tDays(DAY_KEYS[day])}
                  title={tDays(DAY_KEYS[day])}
                  onClick={() => toggleWorkingDay(day)}
                  className={cn(
                    'px-2.5 py-1.5 text-xs rounded-md transition-colors duration-150',
                    selected
                      ? 'bg-primary text-primary-foreground font-medium'
                      : 'bg-muted hover:bg-accent text-foreground'
                  )}
                >
                  {tDays(DAY_SHORT_KEYS[day])}
                </button>
              );
            })}
          </div>
        </SettingItem>
      )}

      {!isSettingHidden('calendarFreeScroll') && (
      <SettingItem
        label={t('calendar_free_scroll')}
        description={t('calendar_free_scroll_desc')}
        locked={isSettingLocked('calendarFreeScroll')}
      >
        <ToggleSwitch
          checked={calendarFreeScroll}
          onChange={(checked) => updateSetting('calendarFreeScroll', checked)}
        />
      </SettingItem>
      )}

      {!isSettingHidden('calendarHoverPreview') && (
      <SettingItem
        label={t('hover_preview')}
        description={t('hover_preview_desc')}
        locked={isSettingLocked('calendarHoverPreview')}
      >
        <Select
          value={calendarHoverPreview}
          onChange={(value) => updateSetting('calendarHoverPreview', value as 'off' | 'instant' | 'delay-500ms' | 'delay-1s' | 'delay-2s')}
          options={[
            { value: 'instant', label: t('hover_preview_instant') },
            { value: 'delay-500ms', label: t('hover_preview_delay_500ms') },
            { value: 'delay-1s', label: t('hover_preview_delay_1s') },
            { value: 'delay-2s', label: t('hover_preview_delay_2s') },
            { value: 'off', label: t('hover_preview_off') },
          ]}
        />
      </SettingItem>
      )}

      {offerMapsProvider && (
      <SettingItem
        label={t('maps_provider')}
        description={t('maps_provider_desc')}
        locked={isSettingLocked('mapsProvider')}
      >
        <Select
          value={mapsProvider}
          onChange={(value) => updateSetting('mapsProvider', value as MapsProvider)}
          options={MAPS_PROVIDERS.map((value) => ({ value, label: MAPS_PROVIDER_NAMES[value] }))}
        />
      </SettingItem>
      )}

      {!isSettingHidden('showBirthdayCalendar') && (
      <SettingItem
        label={t('show_birthday_calendar')}
        description={t('show_birthday_calendar_desc')}
        locked={isSettingLocked('showBirthdayCalendar')}
      >
        <ToggleSwitch
          checked={showBirthdayCalendar}
          onChange={(checked) => updateSetting('showBirthdayCalendar', checked)}
        />
      </SettingItem>
      )}

      {showBirthdayCalendar && addressBooks.length > 1 && !isSettingHidden('birthdayAddressBooks') && (
        <SettingItem
          label={t('birthday_address_books')}
          description={t('birthday_address_books_desc')}
          locked={isSettingLocked('birthdayAddressBooks')}
        >
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('birthday_address_books')}>
            {addressBooks.map((book) => {
              const included = isAddressBookIncludedInBirthdays(book, birthdayAddressBooks, birthdayLogin);
              // The owner follows in brackets, so the name itself is the plain one.
              const label = book.isShared && book.accountName
                ? `${shownName.addressBook({ name: book.name })} (${book.accountName})`
                : shownName.addressBook(book);
              return (
                <button
                  key={book.id}
                  type="button"
                  aria-pressed={included}
                  onClick={() => updateSetting(
                    'birthdayAddressBooks',
                    withLoginChoice(birthdayAddressBooks, book, birthdayLogin, !included),
                  )}
                  className={cn(
                    'px-2.5 py-1.5 text-xs rounded-md transition-colors duration-150',
                    included
                      ? 'bg-primary text-primary-foreground font-medium'
                      : 'bg-muted hover:bg-accent text-foreground'
                  )}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </SettingItem>
      )}

      <FreeBusyShareSetting />

      {isFeatureEnabled('calendarTasksEnabled') && (
      <>
      {!isSettingHidden('enableCalendarTasks') && (
      <SettingItem
        label={t('enable_tasks')}
        description={t('enable_tasks_desc')}
        locked={isSettingLocked('enableCalendarTasks')}
      >
        <ToggleSwitch
          checked={enableCalendarTasks}
          onChange={(checked) => updateSetting('enableCalendarTasks', checked)}
        />
      </SettingItem>
      )}

      {enableCalendarTasks && !isSettingHidden('showTasksOnCalendar') && (
        <SettingItem
          label={t('show_tasks_on_calendar')}
          description={t('show_tasks_on_calendar_desc')}
          locked={isSettingLocked('showTasksOnCalendar')}
        >
          <ToggleSwitch
            checked={showTasksOnCalendar}
            onChange={(checked) => updateSetting('showTasksOnCalendar', checked)}
          />
        </SettingItem>
      )}

      {enableCalendarTasks && !isSettingHidden('showTasksApp') && (
        <SettingItem
          label={t('show_tasks_app')}
          description={t('show_tasks_app_desc')}
          locked={isSettingLocked('showTasksApp')}
        >
          <ToggleSwitch
            checked={showTasksApp}
            onChange={(checked) => updateSetting('showTasksApp', checked)}
          />
        </SettingItem>
      )}

      {!isSettingHidden('showClearAllEvents') && (
        <SettingItem
          label={t('show_clear_all_events')}
          description={t('show_clear_all_events_desc')}
          locked={isSettingLocked('showClearAllEvents')}
        >
          <ToggleSwitch
            checked={showClearAllEvents}
            onChange={(checked) => updateSetting('showClearAllEvents', checked)}
          />
        </SettingItem>
      )}
      </>
      )}

    </SettingsSection>
  );
}
