/** A message body as the reader shows it: a document of its own in an iframe. */
export function bodyFrame(html: string) {
  const iframe = document.createElement('iframe');
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument!;
  doc.body.innerHTML = html;
  return { iframe, doc };
}
