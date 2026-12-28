import type { BootSurface } from "@/lib/boot-skeleton/surfaces";
import { MailSkeletonBody } from "./mail-skeleton";
import { CalendarSkeletonBody } from "./calendar-skeleton";
import { TasksSkeletonBody } from "./tasks-skeleton";
import { ContactsSkeletonBody } from "./contacts-skeleton";
import { FilesSkeletonBody } from "./files-skeleton";
import { SettingsSkeletonBody } from "./settings-skeleton";

/**
 * A surface's content without its frame, for the Pro shell's panes, which
 * host the apps embedded (no rail, no Mountain View shell).
 */
export function SkeletonBody({ surface }: { surface: BootSurface }) {
  switch (surface) {
    case "calendar":
      return <CalendarSkeletonBody />;
    case "tasks":
      return <TasksSkeletonBody />;
    case "contacts":
      return <ContactsSkeletonBody embedded />;
    case "files":
      return <FilesSkeletonBody embedded />;
    case "settings":
      return <SettingsSkeletonBody embedded />;
    default:
      return <MailSkeletonBody embedded />;
  }
}
