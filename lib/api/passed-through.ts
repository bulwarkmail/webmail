/**
 * For answers another server wrote and this one passes on: a mail server's
 * JSON, a calendar feed, a file, whatever a plugin's service says. They come
 * from the webmail's own address, so none of them may act as a page of it.
 * proxy.ts and next.config.ts add nosniff to every API answer.
 */
export const PASSED_THROUGH_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; sandbox",
} as const;

/** Types a browser opens as a document that can hold script. */
const DOCUMENT_TYPE = /^(?:text\/(?:html|xml|xsl)|application\/(?:xhtml\+xml|xml)|image\/svg\+xml|.*\+xml|multipart\/.*)$/;

/** The type another server gave a file, or plain bytes when it names a document. */
export function inertContentType(type: string | null): string {
  const essence = type?.split(';', 1)[0].trim().toLowerCase() ?? '';
  return !type || DOCUMENT_TYPE.test(essence) ? 'application/octet-stream' : type;
}
