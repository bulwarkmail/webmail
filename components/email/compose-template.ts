import { escapeHtml, textToHtmlLines } from "@/lib/html-escape";
import { htmlToPlainText as htmlToPlainTextShared } from "@/lib/html-to-text";
import { sanitizePluginBodyHtml } from "@/lib/email-sanitization";
import { embedTemplateImages, substitutePlaceholders } from "@/lib/template-utils";
import type { EmailTemplate } from "@/lib/template-types";
import { renderTemplateWithPlugins } from "@/stores/template-store";

function htmlToPlainText(html: string): string {
  return htmlToPlainTextShared(html, { paragraphSpacing: true, mailMarkup: true });
}

/**
 * The subject and body a template puts into the composer: its placeholders
 * filled in, in the draft's format, after plugins had their say
 * (onTemplateRender), and with its data: images uploaded as cid: parts.
 */
export async function templateContent(
  template: EmailTemplate,
  filledValues: Record<string, string>,
  { plainTextMode, uploadImage }: {
    plainTextMode: boolean;
    uploadImage: (file: File) => Promise<{ src: string; cid: string } | null>;
  },
): Promise<{ subject: string; body: string }> {
  let filledSubject = Object.keys(filledValues).length > 0
    ? substitutePlaceholders(template.subject, filledValues)
    : template.subject;
  const filledBody = Object.keys(filledValues).length > 0
    ? substitutePlaceholders(template.body, filledValues, { html: !!template.isHTML })
    : template.body;

  // Match the template to the draft's format: an HTML template goes into a
  // plain-text draft as its text, not its markup (#1506).
  let bodyContent = plainTextMode
    ? (template.isHTML ? htmlToPlainText(filledBody) : filledBody)
    : template.isHTML
      ? filledBody
      : `<p>${textToHtmlLines(filledBody)}</p>`;
  // Plugins may rewrite the template before it goes in (onTemplateRender).
  const rendered = await renderTemplateWithPlugins(template.id, {
    subject: filledSubject,
    html: plainTextMode && !template.isHTML ? `<p>${escapeHtml(filledBody).replace(/\n/g, '<br>')}</p>` : bodyContent,
    text: template.isHTML ? htmlToPlainText(filledBody) : filledBody,
  });
  if (rendered) {
    filledSubject = rendered.subject;
    bodyContent = plainTextMode ? rendered.text : sanitizePluginBodyHtml(rendered.html);
  }
  // Its data: images go out as cid: parts, like pasted ones (#1490).
  if (!plainTextMode) bodyContent = await embedTemplateImages(bodyContent, uploadImage);

  return { subject: filledSubject, body: bodyContent };
}
