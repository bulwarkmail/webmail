"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Icons, ImageIcon, Upload } from "@/components/icons";
import { iconForName } from "@/components/icons/named";
import { IconPicker } from "@/components/layout/icon-picker";
import { Avatar, avatarColor } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { useCollectionNames } from "@/hooks/use-collection-names";
import { cn } from "@/lib/cn";
import type { AddressBook, Principal } from "@/lib/jmap/types";
import {
  MAX_AVATAR_FILE_BYTES,
  processAvatarImageFile,
  renderIconSvgToPng,
} from "@/lib/shared-account-avatar";
import {
  SHARED_ICON_COLORS,
  findContactInBookByEmail,
  removeSharedAccountContactPhoto,
  resolveSharedAccountContactEmail,
  resolveSharedAccountContactName,
  resolveSharedContactTargets,
  saveSharedAccountContactPhoto,
} from "@/lib/shared-account-contact";
import { useAuthStore } from "@/stores/auth-store";
import { hasContactPhoto, useContactStore } from "@/stores/contact-store";
import { useSettingsStore } from "@/stores/settings-store";
import { toast } from "@/stores/toast-store";
import { blackOrWhiteOn } from "@/lib/color-transform";

const DEFAULT_ICON = "tabler:users";

export interface SharedAccountIconTarget {
  accountId: string;
  accountName: string;
}

interface SharedAccountIconDialogProps {
  target: SharedAccountIconTarget;
  onClose: () => void;
}

export function SharedAccountIconDialog({ target, onClose }: SharedAccountIconDialogProps) {
  const t = useTranslations("shared_account_icon");
  const shownName = useCollectionNames();
  const bookSelectId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const iconSvgRef = useRef<SVGSVGElement | null>(null);

  const client = useAuthStore((s) => s.client);
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const addressBooks = useContactStore((s) => s.addressBooks);
  const contacts = useContactStore((s) => s.contacts);
  const contactsLoaded = useContactStore((s) => s.contactsLoaded);
  const fetchAddressBooks = useContactStore((s) => s.fetchAddressBooks);
  const fetchContacts = useContactStore((s) => s.fetchContacts);
  const sharedCollectionDefaults = useSettingsStore((s) => s.sharedCollectionDefaults);
  const sessionAccountName = client?.getAccountInfo?.(target.accountId)?.name ?? null;

  const [isLoadingBooks, setIsLoadingBooks] = useState(() =>
    Boolean(client?.supportsContacts?.() && (addressBooks.length === 0 || !contactsLoaded)),
  );
  const [principal, setPrincipal] = useState<Principal | null>(null);

  useEffect(() => {
    if (!client?.supportsContacts?.()) return;
    if (addressBooks.length > 0 && contactsLoaded) return;
    let cancelled = false;
    Promise.all([
      fetchAddressBooks(client),
      fetchContacts(client),
    ])
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setIsLoadingBooks(false);
      });
    return () => {
      cancelled = true;
    };
    // Only kick off on mount for missing data.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  useEffect(() => {
    if (!client?.getAccountOwners) return;
    if (target.accountName.trim().includes("@") || sessionAccountName?.trim().includes("@")) return;
    let cancelled = false;
    client
      .getAccountOwners([target.accountId])
      .then((byId) => {
        if (!cancelled) setPrincipal(byId[target.accountId] ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [client, target.accountId, target.accountName, sessionAccountName]);

  const resolvedEmail = useMemo(
    () =>
      resolveSharedAccountContactEmail({
        accountName: target.accountName,
        sessionAccountName,
        principal,
      }),
    [target.accountName, sessionAccountName, principal],
  );

  const displayName = useMemo(
    () =>
      resolveSharedAccountContactName({
        accountName: target.accountName,
        email: resolvedEmail ?? target.accountName,
        principal,
      }),
    [target.accountName, resolvedEmail, principal],
  );

  const targets = useMemo(
    () =>
      resolveSharedContactTargets({
        sharedAccountId: target.accountId,
        email: resolvedEmail,
        addressBooks,
        contacts,
        activeLocalAccountId: activeAccountId,
        sharedCollectionDefaults,
      }),
    [target.accountId, resolvedEmail, addressBooks, contacts, activeAccountId, sharedCollectionDefaults],
  );

  const defaultBgColor = useMemo(
    () => avatarColor(target.accountName, resolvedEmail ?? target.accountName),
    [target.accountName, resolvedEmail],
  );

  const [mode, setMode] = useState<"icon" | "image">("icon");
  const [selectedIcon, setSelectedIcon] = useState(DEFAULT_ICON);
  // Null until one is picked: the default follows the address, which can come later.
  const [pickedColor, setBackgroundColor] = useState<string | null>(null);
  const backgroundColor = pickedColor ?? defaultBgColor;
  const [uploadedImage, setUploadedImage] = useState<{ uri: string; mediaType: string } | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [selectedBookId, setSelectedBookId] = useState(targets.defaultBookId);
  const [isSaving, setIsSaving] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const effectiveBookId = targets.books.some((b) => b.id === selectedBookId)
    ? selectedBookId
    : targets.defaultBookId;
  const targetBook = targets.books.find((b) => b.id === effectiveBookId) ?? null;

  const existingContact = useMemo(
    () => findContactInBookByEmail(contacts, resolvedEmail, effectiveBookId, activeAccountId),
    [contacts, resolvedEmail, effectiveBookId, activeAccountId],
  );
  const existingHasPhoto = !!(existingContact && hasContactPhoto(existingContact));

  const SelectedIcon = useMemo(() => iconForName(selectedIcon), [selectedIcon]);
  const fgColor = blackOrWhiteOn(backgroundColor);
  const selectedIsPreset = (SHARED_ICON_COLORS as readonly string[]).includes(backgroundColor.toLowerCase());

  const isDirty = mode === "icon"
    ? selectedIcon !== DEFAULT_ICON || backgroundColor !== defaultBgColor
    : uploadedImage !== null;

  const canSave = Boolean(
    client
    && resolvedEmail
    && targetBook
    && !isLoadingBooks
    && (mode === "icon" ? SelectedIcon : uploadedImage),
  );

  const formatBookLabel = (book: AddressBook) =>
    book.isShared && book.accountName
      ? `${shownName.addressBook(book)} (${book.accountName})`
      : shownName.addressBook(book);

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setImageError(null);
    setSaveError(null);
    if (!file.type.startsWith("image/")) {
      setImageError(t("image_invalid"));
      return;
    }
    if (file.size > MAX_AVATAR_FILE_BYTES) {
      setImageError(t("image_too_large"));
      return;
    }
    try {
      const processed = await processAvatarImageFile(file);
      setUploadedImage(processed);
    } catch {
      setImageError(t("image_invalid"));
    }
  };

  const handleSave = async () => {
    if (!client || !resolvedEmail || !targetBook || isSaving || isRemoving) return;
    setSaveError(null);
    setIsSaving(true);
    try {
      let photo: { uri: string; mediaType: string };
      if (mode === "icon") {
        if (!iconSvgRef.current) throw new Error(t("save_failed"));
        photo = await renderIconSvgToPng(iconSvgRef.current, backgroundColor);
      } else {
        if (!uploadedImage) return;
        photo = uploadedImage;
      }
      const saved = await saveSharedAccountContactPhoto({
        client,
        targetBook,
        email: resolvedEmail,
        displayName,
        existingContact,
        photo,
      });
      if (!saved) return;
      toast.success(t("toast_saved"));
      onClose();
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const isRasterError = code === "icon-not-ready" || code === "canvas-unsupported" || code === "icon-render-failed";
      setSaveError(code && !isRasterError ? code : t("save_failed"));
    } finally {
      setIsSaving(false);
    }
  };

  const handleRemove = async () => {
    if (!client || !existingContact || isSaving || isRemoving) return;
    setSaveError(null);
    setIsRemoving(true);
    try {
      const removed = await removeSharedAccountContactPhoto({ client, existingContact });
      if (!removed) return;
      toast.success(t("toast_removed"));
      onClose();
    } catch (error) {
      setSaveError(error instanceof Error && error.message ? error.message : t("remove_failed"));
    } finally {
      setIsRemoving(false);
    }
  };

  const renderBadge = (size: "md" | "sm", attachRef = false) => {
    const boxClass = size === "md" ? "h-10 w-10 rounded-lg" : "h-4 w-4 rounded text-[0.55rem]";
    const iconClass = size === "md" ? "w-6 h-6" : "w-3 h-3";
    if (mode === "icon") {
      return (
        <div
          className={cn("flex shrink-0 items-center justify-center overflow-hidden", boxClass)}
          style={{ backgroundColor, color: fgColor }}
          aria-hidden="true"
        >
          {SelectedIcon && (
            <SelectedIcon
              ref={attachRef ? iconSvgRef : undefined}
              className={iconClass}
              stroke={2.2}
            />
          )}
        </div>
      );
    }
    if (uploadedImage) {
      return (
        <img
          src={uploadedImage.uri}
          alt=""
          className={cn("shrink-0 object-cover", boxClass)}
        />
      );
    }
    return (
      <Avatar
        name={target.accountName}
        email={resolvedEmail ?? target.accountName}
        preferSharedContact
        disableFavicon
        size="sm"
        className={boxClass}
        title={null}
      />
    );
  };

  return (
    <Dialog
      isOpen
      onClose={onClose}
      size="md"
      title={t("title")}
      description={resolvedEmail || target.accountName}
      dirty={isDirty}
      testId="shared-account-icon-dialog"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <div>
            {existingHasPhoto && (
              <Button
                type="button"
                variant="outline"
                onClick={handleRemove}
                disabled={isSaving || isRemoving}
                data-testid="shared-account-icon-remove"
              >
                {t("reset_to_initials")}
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={isSaving || isRemoving}>
              {t("cancel")}
            </Button>
            <Button
              type="button"
              onClick={handleSave}
              disabled={!canSave || isSaving || isRemoving}
              data-testid="shared-account-icon-save"
            >
              {isSaving ? t("saving") : t("save")}
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Live preview */}
        <div className="flex items-center gap-3 rounded-lg border border-border bg-muted/30 p-3">
          {renderBadge("md", true)}
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-2xs font-medium uppercase tracking-wider text-muted-foreground">
              {t("preview_sidebar")}
            </p>
            <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              {renderBadge("sm")}
              <span className="truncate">{target.accountName}</span>
            </div>
          </div>
        </div>

        {/* Mode tabs */}
        <div role="tablist" className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "icon"}
            onClick={() => { setMode("icon"); setSaveError(null); }}
            className={cn(
              "flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
              mode === "icon"
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icons className="h-3.5 w-3.5" aria-hidden="true" />
            {t("tab_icon")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "image"}
            onClick={() => { setMode("image"); setSaveError(null); }}
            className={cn(
              "flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
              mode === "image"
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
            {t("tab_image")}
          </button>
        </div>

        {/* Tab content */}
        {mode === "icon" ? (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-muted-foreground">
                {t("background_color")}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {SHARED_ICON_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    aria-label={color}
                    aria-pressed={backgroundColor.toLowerCase() === color}
                    onClick={() => setBackgroundColor(color)}
                    className={cn(
                      "h-6 w-6 rounded-full transition-transform hover:scale-110 focus-visible:outline-hidden",
                      backgroundColor.toLowerCase() === color && "ring-2 ring-offset-2 ring-offset-background ring-foreground",
                    )}
                    style={{ backgroundColor: color }}
                  />
                ))}
                <label
                  className={cn(
                    "relative h-6 w-6 cursor-pointer overflow-hidden rounded-full border-2 border-dashed border-muted-foreground/40 transition-transform hover:scale-110",
                    !selectedIsPreset && "ring-2 ring-offset-2 ring-offset-background ring-foreground",
                  )}
                  style={!selectedIsPreset ? { backgroundColor } : undefined}
                  title={t("custom_color")}
                >
                  <input
                    type="color"
                    aria-label={t("custom_color")}
                    value={backgroundColor}
                    onChange={(e) => setBackgroundColor(e.target.value)}
                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  />
                  {selectedIsPreset && (
                    <span className="absolute inset-0 flex items-center justify-center text-xs font-bold text-muted-foreground">
                      +
                    </span>
                  )}
                </label>
              </div>
            </div>
            <IconPicker value={selectedIcon} onChange={setSelectedIcon} />
          </div>
        ) : (
          <div className="space-y-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="sr-only"
              data-testid="shared-account-icon-file-input"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                void handleFile(file);
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingFile(true);
              }}
              onDragLeave={() => setIsDraggingFile(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDraggingFile(false);
                void handleFile(e.dataTransfer.files?.[0]);
              }}
              className={cn(
                "flex w-full flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed px-4 py-8 text-center transition-colors",
                isDraggingFile
                  ? "border-primary bg-primary/5"
                  : "border-border hover:border-muted-foreground/60 hover:bg-muted/30",
              )}
            >
              {uploadedImage ? (
                <img
                  src={uploadedImage.uri}
                  alt=""
                  className="h-16 w-16 rounded-lg object-cover"
                />
              ) : (
                <Upload className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
              )}
              <span className="text-sm font-medium text-foreground">
                {uploadedImage ? t("replace_image") : t("choose_image")}
              </span>
              <span className="text-xs text-muted-foreground">{t("image_hint")}</span>
            </button>
            {imageError && (
              <p className="text-xs text-destructive" role="alert">
                {imageError}
              </p>
            )}
          </div>
        )}

        {/* Destination address book */}
        <div className="space-y-1.5 border-t border-border pt-3">
          {isLoadingBooks ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Spinner size="sm" />
              <span>{t("loading_books")}</span>
            </div>
          ) : !resolvedEmail ? (
            <p className="text-xs text-destructive" role="alert">
              {t("no_email_address")}
            </p>
          ) : targets.scope === "none" ? (
            <p className="text-xs text-destructive" role="alert">
              {t("no_writable_book")}
            </p>
          ) : (
            <>
              {targets.scope === "personal-fallback" && (
                <p className="rounded-md bg-muted px-2.5 py-2 text-xs text-muted-foreground">
                  {t("personal_fallback_notice")}
                </p>
              )}
              {targets.books.length === 1 ? (
                <p className="text-xs text-muted-foreground">
                  {t("saved_in_book", { book: formatBookLabel(targets.books[0]) })}
                </p>
              ) : (
                <div className="space-y-1">
                  <label htmlFor={bookSelectId} className="block text-xs font-medium text-muted-foreground">
                    {t("save_in_label")}
                  </label>
                  <select
                    id={bookSelectId}
                    data-testid="shared-account-icon-book-select"
                    value={effectiveBookId}
                    onChange={(e) => setSelectedBookId(e.target.value)}
                    className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground focus:outline-hidden hover:border-muted-foreground/50 transition-colors"
                  >
                    {targets.books.map((book) => (
                      <option key={book.id} value={book.id}>
                        {formatBookLabel(book)}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </>
          )}
        </div>

        {saveError && (
          <p className="text-xs text-destructive" role="alert">
            {saveError}
          </p>
        )}
      </div>
    </Dialog>
  );
}
