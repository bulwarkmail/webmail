import {
  Folder,
  Star,
  Heart,
  Bookmark,
  Tag,
  Flag,
  Briefcase,
  Users,
  Bell,
  Zap,
  Globe,
  Lock,
  Eye,
  MessageSquare,
  Mail,
  Inbox,
  Archive,
  FileText,
  type AppIcon,
} from "@/components/icons";

/** The icons someone can give a folder in Settings > Folders & tags, by the name the setting keeps. */
export const FOLDER_ICON_CHOICES: readonly { name: string; icon: AppIcon }[] = [
  { name: 'Folder', icon: Folder },
  { name: 'Star', icon: Star },
  { name: 'Heart', icon: Heart },
  { name: 'Bookmark', icon: Bookmark },
  { name: 'Tag', icon: Tag },
  { name: 'Flag', icon: Flag },
  { name: 'Briefcase', icon: Briefcase },
  { name: 'Users', icon: Users },
  { name: 'Bell', icon: Bell },
  { name: 'Zap', icon: Zap },
  { name: 'Globe', icon: Globe },
  { name: 'Lock', icon: Lock },
  { name: 'Eye', icon: Eye },
  { name: 'MessageSquare', icon: MessageSquare },
  { name: 'Mail', icon: Mail },
  { name: 'Inbox', icon: Inbox },
  { name: 'Archive', icon: Archive },
  { name: 'FileText', icon: FileText },
];

/** The icon kept under this name, or null for none or one this build doesn't have. */
export function folderIconNamed(name: string | undefined): AppIcon | null {
  return FOLDER_ICON_CHOICES.find((choice) => choice.name === name)?.icon ?? null;
}
