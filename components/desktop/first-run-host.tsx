"use client";

import { useEffect, useRef, useState } from "react";
import { fetchConfig } from "@/hooks/use-config";
import { waitForFullCatalog } from "@/i18n/catalog-ready";
import { getDesktopBridge } from "@/lib/desktop/bridge";
import {
  endFirstRun, firstRunPages, readFirstRunRecord, useFirstRunStore, writeFirstRunRecord, type FirstRunPage, type FirstRunRecord,
} from "@/lib/desktop/first-run";
import { useInterfaceLayoutChoice } from "@/components/settings/use-interface-layout";
import { useAccountStore } from "@/stores/account-store";
import { useAuthStore } from "@/stores/auth-store";
import { usePolicyStore } from "@/stores/policy-store";
import { useSettingsMetadataSyncStore } from "@/stores/settings-metadata-sync";
import { onSettingsLoadSettled, settingsLoadOutcome } from "@/stores/settings-owner";
import { FirstRunDialog } from "./first-run-dialog";

/** The account's own copy of the settings comes with a request of its own: longer than this, it counts as none. */
const METADATA_WAIT_MS = 5_000;
/** Someone who is reading their mail by now isn't interrupted. */
const GIVE_UP_MS = 20_000;

/**
 * Whether the signed-in account is new to Bulwark: it had no settings on the server or in its
 * mailbox. Undefined until that's known, null when it can't be.
 */
function useAccountIsNew(account: string | null): boolean | null | undefined {
  const [syncOn, setSyncOn] = useState<boolean | null>(null);
  const [, settled] = useState(0);
  const [waited, setWaited] = useState(false);
  const hadSettings = useSettingsMetadataSyncStore((s) => s.hadSettings);
  const metadata = useSettingsMetadataSyncStore((s) => s.status);
  useEffect(() => {
    void fetchConfig().then((config) => setSyncOn(config.settingsSyncEnabled === true), () => setSyncOn(false));
    return onSettingsLoadSettled(() => settled((n) => n + 1));
  }, []);
  const outcome = account ? settingsLoadOutcome(account) : undefined;
  useEffect(() => {
    if (outcome !== "none") return;
    const timer = window.setTimeout(() => setWaited(true), METADATA_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [outcome]);
  if (!account || syncOn === null) return undefined;
  // Without sync the settings are this device's own, and it's new.
  if (!syncOn) return true;
  if (outcome === "copy") return false;
  if (outcome === "failed") return null;
  if (outcome === undefined) return undefined;
  if (hadSettings !== null) return !hadSettings;
  return waited || metadata === "unsupported" || metadata === "unreachable" ? true : undefined;
}

/**
 * The policy as far as this account gets it. The page before the sign-in has the public part;
 * asked again, a server that has no session for the account (the app on its own) stays at that.
 */
function usePolicyKnown(account: string | null): boolean {
  const loaded = usePolicyStore((s) => s.loaded);
  const partial = usePolicyStore((s) => s.partial);
  const [askedFor, setAskedFor] = useState<string | null>(null);
  useEffect(() => {
    if (!account || !loaded || !partial || askedFor === account) return;
    let gone = false;
    const done = () => { if (!gone) setAskedFor(account); };
    void usePolicyStore.getState().refreshIfPartial().then(done, done);
    return () => { gone = true; };
  }, [account, loaded, partial, askedFor]);
  return loaded && (!partial || (account !== null && askedFor === account));
}

export function FirstRunHost() {
  const phase = useFirstRunStore((s) => s.phase);
  return phase === "over" ? null : <FirstRun />;
}

function FirstRun() {
  const phase = useFirstRunStore((s) => s.phase);
  const [due, setDue] = useState(false);
  const [record, setRecord] = useState<FirstRunRecord | null>(null);
  const [pages, setPages] = useState<FirstRunPage[]>([]);
  const signedIn = useAuthStore((s) => s.isAuthenticated && !s.isDemoMode);
  const activeAccount = useAccountStore((s) => s.activeAccountId);
  const account = signedIn ? activeAccount : null;
  const policyKnown = usePolicyKnown(account);
  const themeLocked = usePolicyStore((s) => s.getColorModePolicy().locked);
  const { choices, narrow, hidden } = useInterfaceLayoutChoice();
  const isNew = useAccountIsNew(account);

  useEffect(() => {
    const kept = readFirstRunRecord();
    if (kept) {
      setRecord(kept);
      setDue(true);
      return;
    }
    const answer = getDesktopBridge()?.firstRun?.due() ?? Promise.resolve(false);
    void answer.catch(() => false).then((yes) => (yes ? setDue(true) : endFirstRun()));
  }, []);

  // What the account is goes down at once: a moment later its settings are on the server.
  useEffect(() => {
    if (!due || record || !account || isNew === undefined) return;
    if (isNew === null) {
      endFirstRun();
      return;
    }
    const known: FirstRunRecord = { account, isNew, done: [] };
    writeFirstRunRecord(known);
    setRecord(known);
  }, [due, record, account, isNew]);

  const facts = { themeLocked, layouts: choices.length, tabs: choices.includes("tabs") && !narrow, layoutHidden: hidden };
  const factsRef = useRef(facts);
  useEffect(() => { factsRef.current = facts; });
  useEffect(() => {
    if (phase !== "checking" || !record || !account || !policyKnown) return;
    const left = record.account === account ? firstRunPages({ isNew: record.isNew, ...factsRef.current }).filter((page) => !record.done.includes(page)) : [];
    if (left.length === 0) {
      endFirstRun();
      return;
    }
    let gone = false;
    void waitForFullCatalog().then(() => {
      if (gone) return;
      setPages(left);
      useFirstRunStore.setState({ phase: "asking" });
    });
    return () => { gone = true; };
  }, [phase, record, account, policyKnown]);

  useEffect(() => {
    if (phase !== "checking" || !account) return;
    const timer = window.setTimeout(endFirstRun, GIVE_UP_MS);
    return () => window.clearTimeout(timer);
  }, [phase, account]);

  if (phase !== "asking" || !record || account !== record.account) return null;
  return (
    <FirstRunDialog
      pages={pages}
      onAnswered={(page, answered) => writeFirstRunRecord({ ...record, done: answered ? [...pages.slice(0, pages.indexOf(page)), page] : pages.slice(0, pages.indexOf(page)) })}
      onEnd={endFirstRun}
    />
  );
}
