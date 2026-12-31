"use client";

import { useState, useRef, useCallback, useEffect } from "react";
import { useTranslations } from "next-intl";
import { Upload, FileText, AlertTriangle, Check } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import { parseVCard } from "@/lib/vcard/parse";
import { detectDuplicates } from "@/lib/vcard/duplicates";
import { bareUid, ownerKey, remapImportedGroupMembers } from "@/lib/contacts/merge";
import {
  CSV_TARGET_GROUPS, csvToContacts, isCsvFile, matchColumns, readCsv,
  type CsvColumn, type CsvTable, type CsvTarget,
} from "@/lib/contacts/csv-import";
import { decodeText } from "@/lib/decode-text";
import type { AddressBook, ContactCard } from "@/lib/jmap/types";
import { getContactDisplayName, getContactPrimaryEmail, TRUSTED_SENDERS_BOOK_NAME, type ContactsBeforeImport, type NotImported } from "@/stores/contact-store";
import { toast } from "@/stores/toast-store";
import { isOfflineNow } from "@/lib/offline/state";
import { useCollectionNames } from "@/hooks/use-collection-names";
import { AccountGroupedOptions } from "@/components/calendar/calendar-select";

interface ContactImportDialogProps {
  existingContacts: ContactCard[];
  /** The contacts to look for duplicates in, when `existingContacts` may not be complete. */
  loadExisting?: () => Promise<ContactsBeforeImport>;
  onImport: (contacts: ContactCard[], addressBookId?: string, onNotImported?: (left: NotImported) => void) => Promise<number>;
  onClose: () => void;
  /** A file opened from the OS: read at once, as if picked here. */
  initialFile?: File | null;
  /** Books the cards can go into; "Import into" shows when there are two or more. */
  addressBooks?: AddressBook[];
  /** The book open in Contacts: "Import into" starts there. */
  defaultAddressBookId?: string;
  /**
   * Done: the dialog closes and the caller says so (a toast with Show) instead of a
   * page of its own that only has Close. Without it the dialog shows the count.
   */
  onImported?: (count: number, addressBookId?: string) => void;
  /**
   * "Update the existing contacts" for rows already in Contacts (pim-p3-15): what the
   * file has goes into the card it matched. Resolves how many were updated.
   */
  onUpdateExisting?: (pairs: Array<{ existingId: string; card: ContactCard }>) => Promise<number>;
}

/** "adr.home.street" → "t_street"; "phone.fax.home" → "t_phone_fax_home". */
function targetKey(target: CsvTarget): string {
  if (target.startsWith("adr.")) return `t_${target.split(".")[2]}`;
  return `t_${target.replace(/\./g, "_")}`;
}

// Group members can only refer to cards in the same login and account.
function importDuplicates(existing: ContactCard[], incoming: ContactCard[], book?: AddressBook) {
  if (!book || !incoming.some((card) => card.kind === "group")) return detectDuplicates(existing, incoming);
  const owner = ownerKey(book);
  return detectDuplicates(existing.filter((card) => ownerKey(card) === owner), incoming);
}

export function ContactImportDialog({
  existingContacts,
  loadExisting,
  onImport,
  onClose,
  initialFile,
  addressBooks: allBooks = [],
  defaultAddressBookId,
  onImported,
  onUpdateExisting,
}: ContactImportDialogProps) {
  // The app's own Trusted Senders book isn't one the sidebar shows, so it isn't offered here (pim-p3-15).
  const addressBooks = allBooks.filter((book) => book.isShared || book.name !== TRUSTED_SENDERS_BOOK_NAME);
  const tPc = useTranslations("ux_p3_pim_pc");
  // Skip the rows already in Contacts, or put what they have into the cards they matched.
  const [dupeMode, setDupeMode] = useState<"skip" | "update">("skip");
  const t = useTranslations("contacts");
  const shownName = useCollectionNames();
  const tCsv = useTranslations("ux_pim_cimport");
  const tLaunch = useTranslations("pwaLaunch");
  const tCommon = useTranslations("common");
  const fileRef = useRef<HTMLInputElement>(null);
  /** What the duplicates were looked for in, and the newest look. */
  const [looked, setLooked] = useState<ContactsBeforeImport | null>(null);
  const existingIds = new Set((looked?.contacts ?? existingContacts).map((c) => c.id));
  const lookSeq = useRef(0);
  /** A card of a try before this one had no answer. It may be there, also in another account than the one chosen now. */
  const lost = useRef(false);
  const [parsed, setParsed] = useState<ContactCard[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [duplicates, setDuplicates] = useState<Map<number, string>>(new Map());
  const [isImporting, setIsImporting] = useState(false);
  const [result, setResult] = useState<{ count: number; left: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A CSV file waits for its columns to be matched before the preview.
  const [csv, setCsv] = useState<{ table: CsvTable; fileName: string } | null>(null);
  const [columns, setColumns] = useState<CsvColumn[]>([]);
  const [matching, setMatching] = useState(false);
  const pickBook = () => {
    if (defaultAddressBookId && addressBooks.some((b) => b.id === defaultAddressBookId)) return defaultAddressBookId;
    return (addressBooks.find((b) => b.isDefault) ?? addressBooks[0])?.id ?? "";
  };
  const [bookId, setBookId] = useState(pickBook);
  const book = addressBooks.find((b) => b.id === bookId);

  const showCards = useCallback(async (contacts: ContactCard[]) => {
    lookSeq.current += 1;
    const found = loadExisting ? await loadExisting() : null;
    const dupes = importDuplicates(found?.contacts ?? existingContacts, contacts, book);
    setLooked(found);
    setParsed(contacts);
    setDuplicates(dupes);
    setDupeMode("skip");
    const initialSelected = new Set<number>();
    contacts.forEach((_, idx) => {
      if (!dupes.has(idx)) initialSelected.add(idx);
    });
    setSelected(initialSelected);
  }, [existingContacts, loadExisting, book]);

  const readFile = useCallback(async (file: File) => {
    setError(null);
    setResult(null);

    if (file.size > 5 * 1024 * 1024) {
      setError(t("import.file_too_large"));
      return;
    }

    if (isCsvFile(file)) {
      try {
        const table = readCsv(decodeText(new Uint8Array(await file.arrayBuffer())));
        if (table.headers.length === 0 || table.rows.length === 0) {
          setError(t("import.no_contacts"));
          return;
        }
        setCsv({ table, fileName: file.name });
        setColumns(matchColumns(table));
        setMatching(true);
      } catch (error) {
        console.error('Failed to read CSV:', error);
        setError(tCsv("parse_error"));
      }
      return;
    }

    try {
      const text = await file.text();
      const contacts = parseVCard(text);

      if (contacts.length === 0) {
        setError(t("import.no_contacts"));
        return;
      }

      await showCards(contacts);
    } catch (error) {
      console.error('Failed to parse vCard:', error);
      setError(t("import.parse_error"));
    }
  }, [t, tCsv, showCards]);

  const handleFileChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Cleared, or picking the same file again after correcting it is no change.
    e.target.value = "";
    if (file) await readFile(file);
  }, [readFile]);

  const initialFileRead = useRef(false);
  useEffect(() => {
    if (!initialFile || initialFileRead.current) return;
    initialFileRead.current = true;
    void readFile(initialFile);
  }, [initialFile, readFile]);

  const toggleSelect = (idx: number) => {
    const next = new Set(selected);
    if (next.has(idx)) {
      next.delete(idx);
    } else {
      next.add(idx);
    }
    setSelected(next);
  };

  const selectAll = () => {
    setSelected(new Set(parsed.map((_, i) => i)));
  };

  const deselectAll = () => {
    setSelected(new Set());
  };

  const setTarget = (index: number, target: CsvTarget) => {
    setColumns((cols) => cols.map((c) => (c.index === index ? { ...c, target } : c)));
  };

  const anyColumnMatched = columns.some((c) => c.target !== "skip" && c.target !== "type");

  const continueFromColumns = async () => {
    if (!csv) return;
    const contacts = csvToContacts(csv.table, columns);
    if (contacts.length === 0) {
      setError(t("import.no_contacts"));
      return;
    }
    setError(null);
    await showCards(contacts);
    setMatching(false);
  };

  const backToColumns = () => {
    setParsed([]);
    setError(null);
    setMatching(true);
  };

  const backToFile = () => {
    setCsv(null);
    setColumns([]);
    setMatching(false);
    setError(null);
  };

  /** A row that matched a card already in Contacts (not only an earlier row of the file). */
  const updatesExisting = (idx: number) => {
    const match = duplicates.get(idx);
    return dupeMode === "update" && !!onUpdateExisting && match !== undefined && existingIds.has(match);
  };
  const existingDupes = [...duplicates.entries()].filter(([, id]) => existingIds.has(id)).map(([idx]) => idx);

  const chooseDupeMode = (mode: "skip" | "update") => {
    setDupeMode(mode);
    setSelected((current) => {
      const next = new Set(current);
      for (const idx of existingDupes) {
        if (mode === "update") next.add(idx);
        else next.delete(idx);
      }
      return next;
    });
  };

  /** A new look counts only together with the duplicates found in it. */
  const takeLook = (found: ContactsBeforeImport | null, target = book, previous = duplicates) => {
    const pool = found?.contacts ?? existingContacts;
    const poolIds = new Set(pool.map((c) => c.id));
    const dupes = importDuplicates(pool, parsed, target);
    setLooked(found);
    setSelected((current) => {
      const next = new Set(current);
      for (const idx of previous.keys()) if (!dupes.has(idx)) next.add(idx);
      for (const [idx, match] of dupes) {
        if (!previous.has(idx) && !(dupeMode === "update" && onUpdateExisting && poolIds.has(match))) next.delete(idx);
      }
      return next;
    });
    setDuplicates(dupes);
    return dupes;
  };

  /** Another book: its account may be one that didn't answer when the duplicates were looked for. */
  const chooseBook = async (id: string) => {
    setBookId(id);
    setError(null);
    const seq = ++lookSeq.current;
    const target = addressBooks.find((b) => b.id === id);
    const current = parsed.some((card) => card.kind === "group") ? takeLook(looked, target) : duplicates;
    if (!loadExisting || !looked || looked.answered(id)) return;
    const found = await loadExisting();
    if (seq === lookSeq.current) takeLook(found, target, current);
  };

  const handleImport = async () => {
    const chosen = parsed.map((card, idx) => ({ card, idx })).filter(({ idx }) => selected.has(idx));
    if (chosen.length === 0) return;
    setIsImporting(true);
    setError(null);
    const target = addressBooks.length > 0 && bookId ? bookId : undefined;
    let latestLook = looked;
    const isOffline = () => (latestLook ? latestLook.isOffline(target) : isOfflineNow());
    try {
      // Where the cards go it has to be known what is there already: an account that didn't
      // answer, or a try before this one that broke off, may have some of them.
      let found: Map<number, string> | null = null;
      let existingPool = looked?.contacts ?? existingContacts;
      if (loadExisting && looked && (lost.current || !looked.answered(target))) {
        lookSeq.current += 1;
        const again = await loadExisting();
        latestLook = again;
        found = takeLook(again);
        existingPool = again.contacts;
        if (!again.answered(target)) {
          setError(isOffline() ? tLaunch("contacts_need_server") : t("import.not_loaded"));
          return;
        }
        if (again.complete) lost.current = false;
      }
      const activeDupes = found ?? duplicates;
      const activeExistingIds = found ? new Set(existingPool.map((c) => c.id)) : existingIds;
      const willUpdate = (idx: number) => {
        const match = activeDupes.get(idx);
        return dupeMode === "update" && !!onUpdateExisting && match !== undefined && activeExistingIds.has(match);
      };
      const isThere = (idx: number) => !willUpdate(idx) && !!found?.has(idx) && !duplicates.has(idx);
      const already = chosen.filter(({ idx }) => isThere(idx)).length;
      const toImportEntries = chosen.filter(({ idx }) => !willUpdate(idx) && !isThere(idx));
      const importingIndexes = new Set(toImportEntries.map(({ idx }) => idx));
      const cardsById = new Map<string, ContactCard>();
      for (const card of parsed) cardsById.set(card.id, card);
      for (const card of existingPool) cardsById.set(card.id, card);
      const memberMap = new Map<string, string>();
      for (const [idx, matchedId] of activeDupes) {
        if (importingIndexes.has(idx)) continue;
        const incoming = parsed[idx];
        const matched = cardsById.get(matchedId);
        if (!incoming?.uid || !matched) continue;
        memberMap.set(bareUid(incoming.uid), matched.uid || matched.originalId || matched.id);
      }
      const toImport = toImportEntries.map(({ card }) => remapImportedGroupMembers(card, memberMap));
      const toUpdate = chosen
        .filter(({ idx }) => willUpdate(idx))
        .map(({ card, idx }) => ({ existingId: activeDupes.get(idx)!, card: remapImportedGroupMembers(card, memberMap) }));
      let left: NotImported | undefined;
      const count = already + (toImport.length > 0 ? await onImport(toImport, target, (l) => { left = l; }) : 0)
        + (toUpdate.length > 0 && onUpdateExisting ? await onUpdateExisting(toUpdate) : 0);
      const missing = chosen.length - count;
      const title = t("import.not_imported", { count: missing });
      const what = left ? left.reason ?? tCommon("import_again") : undefined;
      if (left && !left.reason) lost.current = true;
      if (count === 0) {
        setError(isOffline() ? tLaunch("contacts_need_server") : left?.reason ? `${title}: ${left.reason}` : title);
        return;
      }
      if (onImported) {
        onClose();
        onImported(count, target);
        if (missing > 0) toast.error(title, what);
        return;
      }
      setResult({ count, left: missing > 0 ? [title, what].filter(Boolean).join(". ") : null });
    } catch (error) {
      console.error('Failed to import contacts:', error);
      setError(isOffline() ? tLaunch("contacts_need_server") : t("import.failed"));
    } finally {
      setIsImporting(false);
    }
  };

  const errorBanner = error && (
    <div role="alert" className="text-sm text-destructive bg-destructive/10 px-3 py-2 rounded-md flex items-center gap-2">
      <AlertTriangle className="w-4 h-4 flex-shrink-0" />
      {error}
    </div>
  );

  const groupLabel = (id: string) => tCsv(`group_${id.replace(".", "_")}`);
  const optionLabel = (groupId: string, target: CsvTarget) => target.startsWith("adr.")
    ? tCsv("address_field", { group: groupLabel(groupId), part: tCsv(targetKey(target)) })
    : tCsv(targetKey(target));

  const footer = result !== null ? undefined : matching ? (
    <>
      <Button variant="outline" onClick={backToFile} className="me-auto">
        {tCsv("back")}
      </Button>
      <Button variant="outline" onClick={onClose}>
        {t("form.cancel")}
      </Button>
      <Button onClick={() => void continueFromColumns()} disabled={!anyColumnMatched}>
        {tCsv("continue")}
      </Button>
    </>
  ) : parsed.length > 0 ? (
    <>
      {csv && (
        <Button variant="outline" onClick={backToColumns} disabled={isImporting}>
          {tCsv("back")}
        </Button>
      )}
      <p className="text-sm text-muted-foreground me-auto self-center">
        {t("import.selected", { count: selected.size })}
      </p>
      <Button variant="outline" onClick={onClose} disabled={isImporting}>
        {t("form.cancel")}
      </Button>
      <Button onClick={handleImport} disabled={isImporting || selected.size === 0}>
        {isImporting ? t("import.importing") : t("import.import_button")}
      </Button>
    </>
  ) : undefined;

  return (
    <Dialog
      isOpen
      onClose={onClose}
      title={t("import.title")}
      size="lg"
      // Picked cards and matched columns are not thrown away by a stray click outside.
      dirty={(parsed.length > 0 || matching) && result === null}
      footer={footer}
    >
      <div className="space-y-4 pt-4">
        {result !== null ? (
          <div className="flex flex-col items-center justify-center py-12">
            <div className="w-12 h-12 rounded-full bg-green-100 dark:bg-green-900 flex items-center justify-center mb-4">
              <Check className="w-6 h-6 text-green-600 dark:text-green-400" />
            </div>
            <p className="text-sm font-medium">{t("import.success", { count: result.count })}</p>
            {result.left && <p role="alert" className="text-sm text-destructive mt-2 max-w-sm text-center">{result.left}</p>}
            <Button variant="outline" size="sm" onClick={onClose} className="mt-4">
              {t("import.close")}
            </Button>
          </div>
        ) : matching && csv ? (
          <>
            {errorBanner}
            <div>
              <h3 className="text-sm font-medium">{tCsv("columns_title")}</h3>
              <p className="text-sm text-muted-foreground mt-1">{tCsv("columns_hint", { file: csv.fileName })}</p>
            </div>
            <div className="border rounded-md max-h-96 overflow-y-auto" data-testid="csv-columns">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-background">
                  <tr className="border-b text-start text-xs text-muted-foreground">
                    <th scope="col" className="px-3 py-2 font-medium text-start">{tCsv("column")}</th>
                    <th scope="col" className="px-3 py-2 font-medium text-start">{tCsv("sample")}</th>
                    <th scope="col" className="px-3 py-2 font-medium text-start">{tCsv("field")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {columns.map((col) => (
                    <tr key={col.index} className={cn(col.target === "skip" && "text-muted-foreground")}>
                      <th scope="row" className="px-3 py-1.5 font-normal text-start max-w-[12rem] truncate" title={col.header}>
                        {col.header || "-"}
                      </th>
                      <td className="px-3 py-1.5 max-w-[12rem] truncate" title={col.sample}>{col.sample}</td>
                      <td className="px-3 py-1.5">
                        <select
                          aria-label={col.header}
                          value={col.target}
                          onChange={(e) => setTarget(col.index, e.target.value as CsvTarget)}
                          className="w-full text-sm bg-transparent border border-input rounded-md px-2 py-1 text-foreground focus:outline-hidden hover:border-muted-foreground/50 transition-colors"
                        >
                          <option value="skip">{tCsv("skip")}</option>
                          {CSV_TARGET_GROUPS.map((group) => (
                            <optgroup key={group.id} label={groupLabel(group.id)}>
                              {group.targets.map((target) => (
                                <option key={target} value={target}>{optionLabel(group.id, target)}</option>
                              ))}
                            </optgroup>
                          ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!anyColumnMatched && <p className="text-sm text-muted-foreground">{tCsv("no_columns")}</p>}
          </>
        ) : parsed.length === 0 ? (
          <>
            <input
              ref={fileRef}
              type="file"
              accept=".vcf,.vcard,.csv,text/csv"
              onChange={handleFileChange}
              className="hidden"
            />

            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className={cn(
                "w-full border-2 border-dashed rounded-lg py-12 px-4",
                "flex flex-col items-center gap-3 transition-colors",
                "hover:border-primary hover:bg-primary/5",
                "text-muted-foreground"
              )}
            >
              <Upload className="w-8 h-8" />
              <p className="text-sm font-medium">{tCsv("file_hint")}</p>
              <p className="text-xs">{tCsv("file_types")}</p>
            </button>

            {errorBanner}
          </>
        ) : (
          <>
            {errorBanner}

            {addressBooks.length > 1 && (
              <label className="flex items-center gap-3 text-sm">
                <span className="font-medium shrink-0">{tCsv("import_into")}</span>
                <select
                  value={bookId}
                  onChange={(e) => void chooseBook(e.target.value)}
                  className="flex-1 min-w-0 text-sm bg-transparent border border-input rounded-md px-2.5 py-1.5 text-foreground focus:outline-hidden hover:border-muted-foreground/50 transition-colors"
                >
                  <AccountGroupedOptions
                    items={addressBooks}
                    label={(book) => (book.isShared && book.accountName && !shownName.addressBook(book).includes(book.accountName) ? `${shownName.addressBook(book)} (${book.accountName})` : shownName.addressBook(book))}
                  />
                </select>
              </label>
            )}

            {looked && !looked.complete && (
              <p className="text-sm text-muted-foreground" data-testid="import-not-all-read">{t("import.not_all_read")}</p>
            )}

            <div className="flex items-center justify-between">
              <p className="text-sm text-muted-foreground">
                {t("import.found", { count: parsed.length })}
              </p>
              <div className="flex gap-2">
                <Button variant="ghost" size="sm" onClick={selectAll}>
                  {t("import.select_all")}
                </Button>
                <Button variant="ghost" size="sm" onClick={deselectAll}>
                  {t("import.deselect_all")}
                </Button>
              </div>
            </div>

            {onUpdateExisting && existingDupes.length > 0 && (
              <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm" data-testid="import-duplicates-choice">
                <legend className="sr-only">{tPc("dupes_legend", { count: existingDupes.length })}</legend>
                <span aria-hidden="true" className="font-medium">{tPc("dupes_legend", { count: existingDupes.length })}</span>
                <label className="flex items-center gap-1.5">
                  <input type="radio" name="import-dupes" checked={dupeMode === "skip"} onChange={() => chooseDupeMode("skip")} />
                  {tPc("dupes_skip")}
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="radio" name="import-dupes" checked={dupeMode === "update"} onChange={() => chooseDupeMode("update")} />
                  {tPc("dupes_update")}
                </label>
              </fieldset>
            )}

            <div className="border rounded-md divide-y divide-border max-h-96 overflow-y-auto">
              {parsed.map((contact, idx) => {
                const cName = getContactDisplayName(contact);
                const cEmail = getContactPrimaryEmail(contact);
                const isDupe = duplicates.has(idx);
                const isSelected = selected.has(idx);

                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => toggleSelect(idx)}
                    className={cn(
                      "w-full flex items-center gap-3 px-3 py-2.5 text-start transition-colors hover:bg-muted",
                      isSelected && "bg-primary/5"
                    )}
                  >
                    <div className={cn(
                      "w-5 h-5 rounded border flex items-center justify-center flex-shrink-0 transition-colors",
                      isSelected ? "bg-primary border-primary text-primary-foreground" : "border-border"
                    )}>
                      {isSelected && <Check className="w-3 h-3" />}
                    </div>
                    <FileText className="w-4 h-4 text-muted-foreground flex-shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium truncate">{cName || cEmail || "-"}</div>
                      {cEmail && cName && (
                        <div className="text-xs text-muted-foreground truncate">{cEmail}</div>
                      )}
                    </div>
                    {isDupe && (
                      <span className="text-xs px-1.5 py-0.5 rounded bg-warning/15 text-warning flex-shrink-0">
                        {isSelected && updatesExisting(idx) ? tPc("dupes_updates") : t("import.duplicate")}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
