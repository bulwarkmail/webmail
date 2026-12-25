"use client";

import { useTranslations } from "next-intl";
import { File, FilePlus, FileSpreadsheet, FileText, Presentation } from "@/components/icons";
import { ContextMenuItem, ContextMenuSubMenu } from "@/components/ui/context-menu";

/** The kind of document a format makes, for its label; null for an unknown one. */
function formatKind(ext: string): "text" | "document" | "spreadsheet" | "presentation" | "pdf" | null {
  if (ext === "txt") return "text";
  if (["docx", "odt", "doc", "rtf"].includes(ext)) return "document";
  if (["xlsx", "ods", "xls"].includes(ext)) return "spreadsheet";
  if (["pptx", "odp", "ppt"].includes(ext)) return "presentation";
  if (ext === "pdf") return "pdf";
  return null;
}

const KIND_ICONS = { text: File, document: FileText, spreadsheet: FileSpreadsheet, presentation: Presentation, pdf: FileText };

/** What "New file" can make: a text file, and the document formats a WOPI editor creates (#1393). */
export function newFileChoices(formats: string[]): string[] {
  return ["txt", ...formats.filter((ext) => ext !== "txt")];
}

/** "Spreadsheet (.xlsx)" */
export function formatLabel(ext: string, t: (key: string) => string): string {
  const kind = formatKind(ext);
  return kind ? `${t(`format_${kind}`)} (.${ext})` : `.${ext}`;
}

function formatIcon(ext: string) {
  const kind = formatKind(ext);
  return kind ? KIND_ICONS[kind] : File;
}

/** The New menu's entry for a file: a text file, or with a document editor the format to start from. */
export function NewFileMenuItem({ formats, onPick }: { formats: string[]; onPick: (ext: string) => void }) {
  const t = useTranslations("files");
  const tMenu = useTranslations("menuAudit");
  if (formats.length === 0) return <ContextMenuItem icon={FilePlus} label={tMenu("files_new_text_file")} onClick={() => onPick("txt")} />;
  return (
    <ContextMenuSubMenu icon={FilePlus} label={t("new_file")} testId="files-new-file">
      {newFileChoices(formats).map((ext) => (
        <ContextMenuItem key={ext} icon={formatIcon(ext)} label={formatLabel(ext, t)} onClick={() => onPick(ext)} testId={`files-new-${ext}`} />
      ))}
    </ContextMenuSubMenu>
  );
}
