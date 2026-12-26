import { IS_LITE_STALWART } from "@/lib/lite";

export const IBIS_OFFICE_URL = IS_LITE_STALWART ? process.env.NEXT_PUBLIC_IBIS_OFFICE_URL?.trim() : undefined;
export const IBIS_ATTACHMENT_LIMIT = 25 * 1024 * 1024;

const FORMATS: Readonly<Record<string, string>> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export interface IbisAttachment {
  blobId?: string;
  name?: string | null;
  type: string;
  size: number;
}

export function isIbisAttachment(attachment: IbisAttachment): attachment is IbisAttachment & { blobId: string; name: string } {
  if (!attachment.blobId || !attachment.name || !Number.isFinite(attachment.size) || attachment.size <= 0 || attachment.size > IBIS_ATTACHMENT_LIMIT) return false;
  const extension = /\.(docx|xlsx|pptx)$/i.exec(attachment.name)?.[1]?.toLowerCase();
  const mimeType = attachment.type.split(";")[0].trim().toLowerCase();
  return !!extension && (mimeType === FORMATS[extension] || mimeType === "application/octet-stream");
}
