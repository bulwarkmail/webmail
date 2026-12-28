"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Folder } from "@/components/icons";
import { InlineNameField } from "@/components/ui/inline-name-field";
import { ResourceIcon, type IconOptions } from "@/components/files/file-item-parts";
import { fileExtension } from "@/lib/file-name-rules";
import { isSharedFilesPage, useFileStore, type FileResource } from "@/stores/file-store";

/** Saves a name; resolves with why it couldn't, to show under the field. */
type SaveName = Promise<string | null | void>;

interface Naming {
  /** One per field: a second "New folder" is another field. */
  key: number;
  /** The login and folder it was started in: a name typed there is never saved anywhere else. */
  login: string | null;
  parentId: string | null;
  what:
    | { kind: "folder" }
    | { kind: "file"; ext: string }
    | { kind: "rename"; where: "list" | "tree"; resource: FileResource };
}

interface FilesNamingOptions {
  resources: FileResource[];
  /** The rows of the list as shown. */
  listed: FileResource[];
  allFolders: FileResource[];
  currentParentId: string | null;
  /** The name of the folder on screen. */
  folderName: string;
  iconOptions: IconOptions;
  /** Tiles draw their own picture beside the field. */
  tiles: boolean;
  validate: (name: string) => string | null;
  onCreateFolder: (name: string, parentId: string | null) => SaveName;
  onCreateFile: (name: string, parentId: string | null) => SaveName;
  onRename: (oldName: string, newName: string) => SaveName;
  onRenameNode: (id: string, newName: string) => SaveName;
  /** The item that has the name now, in the list. */
  onNamed: (name: string) => void;
  /** The list's element for a name, which gets the focus once the field is gone. */
  rowOf: (name: string) => HTMLElement | null | undefined;
}

/** The field for a name typed in the list: a new item's (id null), or one item's. */
export interface ListNameField {
  id: string | null;
  field: ReactNode;
}

/** The field for a folder's new name in the tree, drawn at that depth. */
export interface TreeNameField {
  id: string;
  field: (indent: string) => ReactNode;
}

const draft = (name: string, isDirectory: boolean) => ({ id: "", name, isDirectory }) as FileResource;

/** Names typed where the item is or will be: new folders and files, and renaming in the list and the folder tree. */
export function useFilesNaming({
  resources, listed, allFolders, currentParentId, folderName, iconOptions, tiles, validate,
  onCreateFolder, onCreateFile, onRename, onRenameNode, onNamed, rowOf,
}: FilesNamingOptions) {
  const t = useTranslations("files");
  const tNaming = useTranslations("mailbox_context_menu");
  const login = useFileStore((s) => s.currentAccountId);
  const [naming, setNaming] = useState<Naming | null>(null);
  const count = useRef(0);
  // On its way to the server: a listing that comes back first has the name already.
  const saving = useRef<string | null>(null);
  const named = useRef<string | null>(null);

  const start = useCallback((what: Naming["what"], parentId: string | null) => {
    named.current = what.kind === "rename" ? what.resource.name : null;
    count.current += 1;
    setNaming({ key: count.current, login: useFileStore.getState().currentAccountId, parentId, what });
  }, []);
  const startNew = useCallback((what: { kind: "folder" } | { kind: "file"; ext: string }, parentId: string | null = currentParentId) => start(what, parentId), [start, currentParentId]);
  const startRename = useCallback((resource: FileResource) => start({ kind: "rename", where: "list", resource }, currentParentId), [start, currentParentId]);
  const startRenameInTree = useCallback((folder: FileResource) => start({ kind: "rename", where: "tree", resource: folder }, folder.parentId ?? null), [start]);

  // Its folder was left, or the item went.
  const { what } = naming ?? {};
  const inTree = what?.kind === "rename" && what.where === "tree";
  const here = !!naming && naming.login === login && (inTree
    ? allFolders.some((f) => f.id === (what.kind === "rename" ? what.resource.id : null))
    : naming.parentId === currentParentId && (what?.kind !== "rename" || listed.some((r) => r.id === what.resource.id)));
  useEffect(() => {
    if (naming && !here) setNaming((now) => (now === naming ? null : now));
  }, [naming, here]);

  if (!naming || !here || !what) return { startNew, startRename, startRenameInTree, listField: null, treeField: null };

  const { parentId } = naming;
  const renamed = what.kind === "rename" ? what.resource : null;
  // A document's extension is fixed, it was picked in the menu. A text file may have any, and gets .txt without one.
  const suffix = what.kind === "file" && what.ext !== "txt" ? `.${what.ext}` : "";
  const complete = (name: string) => (what.kind === "file" && !suffix && !fileExtension(name) ? `${name}.txt` : name);
  const siblings = parentId === currentParentId ? resources : allFolders.filter((f) => (f.parentId ?? null) === parentId);
  const check = (typed: string) => {
    const name = complete(typed);
    if (saving.current === name) return null;
    const problem = validate(name);
    if (problem) return problem;
    // A page of shared files lists them from any folder of their owner: names may repeat there.
    const taken = !isSharedFilesPage(parentId) && siblings.some((r) => r.id !== renamed?.id && (r.serverName ?? r.name) === name);
    return taken ? t("name_taken") : null;
  };
  const send = (name: string): SaveName => {
    if (what.kind === "folder") return onCreateFolder(name, parentId);
    if (what.kind === "file") return onCreateFile(name, parentId);
    // By its name only while that folder is open: another one may have a file called the same.
    const listedHere = what.where === "list" && useFileStore.getState().currentParentId === parentId;
    return listedHere ? onRename(what.resource.name, name) : onRenameNode(what.resource.id, name);
  };
  const save = async (typed: string) => {
    const name = complete(typed + suffix);
    if (useFileStore.getState().currentAccountId !== naming.login) return null;
    saving.current = name;
    try {
      const reason = await send(name);
      if (reason) return reason;
      named.current = name;
      if (!inTree && useFileStore.getState().currentParentId === parentId) onNamed(name);
      return null;
    } finally {
      saving.current = null;
    }
  };

  const icon = tiles && !inTree
    ? undefined
    // As wide as a row's thumbnail, and as far from the name.
    : <span className="flex w-6 me-1 justify-center"><ResourceIcon resource={renamed ?? draft(`new.${what.kind === "file" ? what.ext : ""}`, what.kind === "folder")} size="sm" options={iconOptions} /></span>;
  const field = (props: { icon?: ReactNode; indent: string; className?: string; returnFocusTo: () => HTMLElement | null | undefined }) => (
    <InlineNameField
      key={naming.key}
      label={renamed ? tNaming("name_rename", { name: renamed.name }) : what.kind === "folder" ? tNaming("name_in", { parent: folderName }) : t("file_name")}
      placeholder={renamed ? t("new_name") : what.kind === "folder" ? t("new_folder_name") : t("file_name")}
      defaultValue={renamed?.name}
      // A file keeps its extension unless the user means to change it.
      selectBaseName={!!renamed && !renamed.isDirectory}
      suffix={suffix}
      validate={check}
      onSave={save}
      onClose={() => setNaming((now) => (now === naming ? null : now))}
      testId="files-name-field"
      {...props}
    />
  );
  const listField: ListNameField | null = inTree ? null : {
    id: renamed?.id ?? null,
    field: field({
      icon,
      indent: "0px",
      className: tiles ? "max-md:px-0 pe-0" : "max-md:px-0 md:max-w-lg",
      returnFocusTo: () => (named.current ? rowOf(named.current) : null),
    }),
  };
  const treeField: TreeNameField | null = inTree && renamed ? {
    id: renamed.id,
    field: (indent) => field({
      icon: <Folder className="size-4 text-muted-foreground" />,
      indent,
      returnFocusTo: () => document.querySelector<HTMLElement>(`[data-folder-id="${CSS.escape(renamed.id)}"] [data-folder-open]`),
    }),
  } : null;
  return { startNew, startRename, startRenameInTree, listField, treeField };
}
