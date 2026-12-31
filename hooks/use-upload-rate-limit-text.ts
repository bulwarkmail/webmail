import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { isServerBusy, retryAfterMinutes, uploadRateLimit } from "@/lib/jmap/core/upload-errors";

/**
 * The line that explains an upload the server refused for a time: too many
 * uploads (HTTP 429), with the wait the server asked for when it said, or too
 * many at once. Undefined for any other error.
 */
export function useUploadRateLimitText(): (error: unknown) => string | undefined {
  const t = useTranslations("upload_rate_limit");
  return useCallback((error: unknown) => {
    if (isServerBusy(error)) return t("server_busy");
    const limit = uploadRateLimit(error);
    if (!limit) return undefined;
    return limit.retryAfterMs !== undefined
      ? t("retry_in", { minutes: retryAfterMinutes(limit.retryAfterMs) })
      : t("retry_later");
  }, [t]);
}
