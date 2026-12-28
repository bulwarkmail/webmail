"use client";

import { useTranslations } from "next-intl";
import {
  ContextMenu,
  ContextMenuHeader,
  ContextMenuItem,
} from "@/components/ui/context-menu";
import { MenuGroups, MoreActionsSubMenu } from "@/components/ui/more-actions-submenu";
import {
  Eye,
  Pencil,
  CopyPlus,
  Copy,
  Download,
  Video,
  Link as LinkIcon,
  Trash2,
  Printer,
  Check,
  HelpCircle,
  X,
  Forward,
} from "@/components/icons";
import type { CalendarEvent, CalendarParticipant } from "@/lib/jmap/types";
import { buildCalendarPath } from "@/lib/deep-links";
import { useCopyLink } from "@/hooks/use-copy-link";
import { findMeetingLink } from "@/lib/event-links";

interface Position {
  x: number;
  y: number;
}

interface EventContextMenuProps {
  event: CalendarEvent;
  position: Position;
  isOpen: boolean;
  onClose: () => void;
  menuRef: React.RefObject<HTMLDivElement | null>;
  /** Outside the calendar (a side panel): opens the event there. */
  onOpen?: () => void;
  onEdit?: () => void;
  onDuplicate?: () => void;
  onExportICS?: () => void;
  onCopyTitle: () => void;
  onCopyMeetingLink?: () => void;
  onDelete?: () => void;
  /** Prints the event on a sheet of its own. */
  onPrint?: () => void;
  /** False for an event the user can't change (a birthday, a subscription, a read-only share): no Edit or Delete. */
  editable?: boolean;
  /**
   * Answer the invitation from the grid (pim-9): Accept, Maybe and Decline
   * at the top. Only for an event the user is invited to.
   */
  onRespond?: (status: CalendarParticipant["participationStatus"]) => void;
  /** The answer given so far; its item is left out. */
  responseStatus?: CalendarParticipant["participationStatus"] | null;
  /**
   * Answer for the owner of a shared calendar (#1760), above the user's
   * own answer, each under a heading.
   */
  ownerAnswer?: {
    name: string;
    status: CalendarParticipant["participationStatus"] | null;
    onRespond: (status: CalendarParticipant["participationStatus"]) => void;
  };
  /** Only the answers: the menu of the "?" / "Reply" marker. */
  answersOnly?: boolean;
  /** "Copy to <address>", one per other signed-in account (pim-p2-16). */
  copyTo?: Array<{ address: string; onCopy: () => void }>;
  /** "Copy to calendar…" for an event the user can't change, such as a subscription's (#1513). */
  onCopyToCalendar?: () => void;
  /** Opened over a dialog or popover: drawn at z-[70] rather than z-50. */
  overDialog?: boolean;
  /** Forward the meeting's invitation in the composer (#1797). Only for a meeting. */
  onForward?: () => void;
}

export function EventContextMenu({
  event,
  position,
  isOpen,
  onClose,
  menuRef,
  onOpen,
  onEdit,
  onDuplicate,
  onExportICS,
  onCopyTitle,
  onCopyMeetingLink,
  onDelete,
  onPrint,
  editable = true,
  onRespond,
  responseStatus,
  ownerAnswer,
  answersOnly = false,
  copyTo = [],
  onCopyToCalendar,
  overDialog = false,
  onForward,
}: EventContextMenuProps) {
  const tP2 = useTranslations("ux_p2_pim_cal");
  const t = useTranslations("calendar");
  const tFiles = useTranslations("files");
  const tDeepLink = useTranslations("deep_link");
  const tP3 = useTranslations("ux_p3_pim_cal");
  const tDelegate = useTranslations("calendar_delegate");
  const tForward = useTranslations("calendar_forward");
  const copyLink = useCopyLink();

  const handle = (fn: () => void) => () => {
    fn();
    onClose();
  };

  const hasMeetingLink = !!findMeetingLink(event);

  const answerItems = (
    status: CalendarParticipant["participationStatus"] | null | undefined,
    respond: (status: CalendarParticipant["participationStatus"]) => void,
    testId: string,
  ) => (
    <>
      {status !== "accepted" && (
        <ContextMenuItem icon={Check} label={t("participants.accept")} onClick={handle(() => respond("accepted"))} testId={`${testId}-accepted`} />
      )}
      {status !== "tentative" && (
        <ContextMenuItem icon={HelpCircle} label={t("participants.maybe")} onClick={handle(() => respond("tentative"))} testId={`${testId}-tentative`} />
      )}
      {status !== "declined" && (
        <ContextMenuItem icon={X} label={t("participants.decline")} onClick={handle(() => respond("declined"))} testId={`${testId}-declined`} />
      )}
    </>
  );
  const ownAnswers = onRespond ? answerItems(responseStatus, onRespond, "grid-answer") : null;
  const answers = ownerAnswer ? (
    <>
      <ContextMenuHeader>{tDelegate("answer_for", { name: ownerAnswer.name })}</ContextMenuHeader>
      {answerItems(ownerAnswer.status, ownerAnswer.onRespond, "grid-answer-owner")}
      {ownAnswers && (
        <>
          <ContextMenuHeader>{t("participants.rsvp_label")}</ContextMenuHeader>
          {ownAnswers}
        </>
      )}
    </>
  ) : ownAnswers;

  if (answersOnly && answers) {
    return (
      <ContextMenu ref={menuRef} isOpen={isOpen} position={position} onClose={onClose} overDialog={overDialog}>
        {answers}
      </ContextMenu>
    );
  }

  const copies = [
    ...copyTo.map((target) => (
      <ContextMenuItem
        key={target.address}
        icon={Copy}
        label={tP2("copy_to_account", { address: target.address })}
        onClick={handle(target.onCopy)}
        testId="event-copy-to-account"
      />
    )),
    onCopyToCalendar && (
      <ContextMenuItem
        key="copy-to-calendar"
        icon={Copy}
        label={tP2("copy_to_calendar")}
        onClick={handle(onCopyToCalendar)}
        testId="event-copy-to-calendar"
      />
    ),
  ];
  const texts = [
    <ContextMenuItem key="title" icon={Copy} label={t("events.copy_title")} onClick={handle(onCopyTitle)} />,
    // Permalink into Bulwark (#733) - distinct from the meeting URL,
    // which points at whatever conferencing tool the organiser used.
    <ContextMenuItem
      key="link"
      icon={LinkIcon}
      label={tDeepLink("copy_event")}
      onClick={handle(() => {
        void copyLink(buildCalendarPath({
          view: "month",
          date: null,
          eventId: event.id,
          accountId: event.accountId,
        }));
      })}
    />,
  ];
  const files = [
    onExportICS && <ContextMenuItem key="export" icon={Download} label={t("events.export_ics")} onClick={handle(onExportICS)} />,
    // It opens the print dialog: "Print…", as in the File menu (pim-p3-17).
    onPrint && <ContextMenuItem key="print" icon={Printer} label={tP3("print")} onClick={handle(onPrint)} />,
  ];

  return (
    <ContextMenu ref={menuRef} isOpen={isOpen} position={position} onClose={onClose} overDialog={overDialog}>
      <MenuGroups
        groups={[
          [answers],
          [
            onOpen && <ContextMenuItem key="open" icon={Eye} label={tFiles("open")} onClick={handle(onOpen)} />,
            editable && onEdit && <ContextMenuItem key="edit" icon={Pencil} label={t("events.edit")} onClick={handle(onEdit)} />,
            onDuplicate && <ContextMenuItem key="duplicate" icon={CopyPlus} label={t("events.duplicate")} onClick={handle(onDuplicate)} />,
            onForward && <ContextMenuItem key="forward" icon={Forward} label={tForward("menu")} onClick={handle(onForward)} testId="event-forward" />,
            hasMeetingLink && onCopyMeetingLink && (
              <ContextMenuItem key="meeting-link" icon={Video} label={t("events.copy_link")} onClick={handle(onCopyMeetingLink)} />
            ),
            // An event the user can't change is copied into a calendar of their own.
            ...(editable ? [] : copies),
          ],
          // A side panel's few entries need no second level.
          ...(onOpen
            ? [texts, files]
            : [[
                <MoreActionsSubMenu key="more">
                  <MenuGroups groups={[editable ? copies : [], texts, files]} />
                </MoreActionsSubMenu>,
              ]]),
          [editable && onDelete && <ContextMenuItem key="delete" icon={Trash2} label={t("events.delete")} onClick={handle(onDelete)} destructive />],
        ]}
      />
    </ContextMenu>
  );
}
