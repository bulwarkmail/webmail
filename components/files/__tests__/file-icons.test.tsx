import { describe, expect, it } from 'vitest';
import { getFileIconByName, isImageFile } from '../file-icons';

const colourOf = (name: string) => (getFileIconByName(name, 'sm').props as { className: string }).className;

describe('file icons', () => {
  it('goes by the extension', () => {
    expect(colourOf('Backup.ZIP')).toContain('text-amber-600');
    expect(colourOf('logo.svg')).toContain('text-orange-500');
    expect(isImageFile('photo.JPG')).toBe(true);
  });

  it('gives a name without an extension no type', () => {
    expect(colourOf('zip')).toContain('text-muted-foreground');
    expect(colourOf('pdf')).toContain('text-muted-foreground');
    expect(isImageFile('png')).toBe(false);
  });
});
