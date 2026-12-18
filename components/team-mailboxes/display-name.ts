/** A person's name as notes show it: the name, else the address's local part. */
export function displayName(author: { name?: string; email: string }): string {
  return author.name?.trim() || author.email.split('@')[0];
}
