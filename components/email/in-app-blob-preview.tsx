"use client";

import { useCallback, useRef, useState } from "react";
import type { Email } from "@/lib/jmap/types";
import { saveBlobAs } from "@/lib/download-guard";
import { FilePreviewModal } from "@/components/files/file-preview-modal";

/** A part the browser holds as a Blob (decrypted, TNEF, a cid: part), shown in the app. */
export interface InAppBlob {
  name: string;
  downloadName: string;
  blob: Blob;
  contentType: string;
}

/**
 * The in-app preview of a part held as a Blob, for when an installed app
 * can't open its blob: URL in a window of its own (#865). Its Download goes
 * through the download policy of the message's account.
 */
export function useInAppBlobPreview(email: Email | null | undefined, linksOff: boolean) {
  const [shown, setShown] = useState<InAppBlob | null>(null);
  const emailRef = useRef(email);
  emailRef.current = email;
  const getContent = useCallback(async () => {
    if (!shown) throw new Error('No attachment selected');
    return { blob: shown.blob, contentType: shown.contentType };
  }, [shown]);
  const download = useCallback(() => {
    if (!shown) return;
    saveBlobAs(shown.blob, shown.downloadName, { kind: 'attachment', subject: emailRef.current });
  }, [shown]);
  const preview = shown ? (
    <FilePreviewModal
      name={shown.name}
      onClose={() => setShown(null)}
      onDownload={download}
      getFileContent={getContent}
      linksOff={linksOff}
      policyAccount={email ?? undefined}
    />
  ) : null;
  return { show: setShown, preview };
}
