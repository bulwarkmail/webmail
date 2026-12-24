'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import { useDevicePolicy, useStrictestDevices } from '@/hooks/use-device-policy';
import { DOWNLOAD_BLOCKED_EVENT, downloadAllowed, type DownloadKind } from '@/lib/download-guard';
// Installs the download guard (lib/download-guard.ts) for every page.
import { devicesForAccount, getStrictestDevices, signedInAccountIds, type DevicePolicy } from '@/lib/device-policy';
import { blockMediaSaving, deviceAccountOf } from '@/lib/device-frame';
import { useMailTransferStore } from '@/stores/mail-transfer-store';
import { toast } from '@/stores/toast-store';

/**
 * The device policy a picture in the app's page follows: the account of the
 * app's marked region around it (deviceAccountOf), if that is an account
 * signed in here ('' is the active one); else the strictest account.
 */
export function mediaPolicyOf(picture: Element): DevicePolicy {
  const account = deviceAccountOf(picture);
  if (account === undefined || (account !== '' && !signedInAccountIds().includes(account))) return getStrictestDevices();
  return devicesForAccount(account || null);
}

/** Set on <html> while printing is off; app/print.css then prints only the note. */
export const NO_PRINT_ATTRIBUTE = 'data-no-print';

/**
 * The page-wide parts of the device policies (Organisation > Devices):
 * - says why nothing happened when a download or export was refused;
 * - Ctrl+P and the browser's Print menu print a page that only says
 *   printing is turned off (they can't be stopped, only blanked);
 * - an export that runs or waits for its download is stopped and its file
 *   deleted when "No export" is switched on while it runs;
 * - under "No downloads" no picture in the app's page can be saved with
 *   the context menu or dragged out: one listener for the whole page, so
 *   every render path is covered (the reply quote's shadow root, plugin
 *   HTML, structured-mail cards, the PDF and image previews). A region
 *   marked with DEVICE_ACCOUNT_ATTR follows its account's policy, the rest
 *   the strictest signed-in account's. Message frames run their own
 *   blocker (email-body-frame.tsx); attachment previews carry the policy's
 *   style (lib/attachment-frame-document.ts).
 */
export function DevicePolicyHost() {
  const t = useTranslations('device_policy');
  const strictest = useStrictestDevices();
  const activeNoExport = useDevicePolicy().noExport;

  useEffect(() => {
    const onBlocked = (event: Event) => {
      const kind = (event as CustomEvent<{ kind?: DownloadKind }>).detail?.kind;
      toast.info(kind === 'export' ? t('export_blocked') : t('download_blocked'));
    };
    window.addEventListener(DOWNLOAD_BLOCKED_EVENT, onBlocked);
    return () => window.removeEventListener(DOWNLOAD_BLOCKED_EVENT, onBlocked);
  }, [t]);

  // Read at the event, not at render: nothing renders again when the policy changes.
  useEffect(() => blockMediaSaving(document, (picture) => mediaPolicyOf(picture).noDownloads, { appDragSources: true }), []);

  useEffect(() => {
    const root = document.documentElement;
    if (strictest.noPrint) root.setAttribute(NO_PRINT_ATTRIBUTE, '');
    else root.removeAttribute(NO_PRINT_ATTRIBUTE);
    return () => root.removeAttribute(NO_PRINT_ATTRIBUTE);
  }, [strictest.noPrint]);

  useEffect(() => {
    if (!activeNoExport) return;
    const store = useMailTransferStore.getState();
    if (store.job?.kind !== 'export') return;
    const job = store.job;
    store.cancelJob('policy');
    // This closes the dialog too, which would otherwise be gone with no reason given.
    downloadAllowed('export', null);
    // The private file goes at once, once the job has stopped: nothing may download it any more.
    const discard = () => {
      if (useMailTransferStore.getState().job?.controller === job.controller) useMailTransferStore.getState().close({ now: true });
    };
    if (job.finished) void job.finished.then(discard, discard);
    else discard();
  }, [activeNoExport]);

  // Not in the page's first draw, which has to be what the server sent.
  const [drawn, setDrawn] = useState(false);
  useEffect(() => setDrawn(true), []);
  if (!strictest.noPrint || !drawn) return null;
  return createPortal(
    <div data-print-blocked="" aria-hidden="true">
      <p>{t('print_blocked')}</p>
    </div>,
    document.body,
  );
}
