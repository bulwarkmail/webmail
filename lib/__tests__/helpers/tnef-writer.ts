/** Writes winmail.dat (TNEF) bytes, little-endian as the parser reads them. */
export class ByteWriter {
  private bytes: number[] = [];
  u8(n: number) { this.bytes.push(n & 0xff); return this; }
  u16(n: number) { return this.u8(n).u8(n >>> 8); }
  u32(n: number) { return this.u8(n).u8(n >>> 8).u8(n >>> 16).u8(n >>> 24); }
  raw(arr: number[]) { for (const b of arr) this.u8(b); return this; }
  build() { return new Uint8Array(this.bytes); }
}

export const bytesOf = (s: string) => [...new TextEncoder().encode(s)];

export function tnefRecord(w: ByteWriter, level: number, attrID: number, data: number[]) {
  return w.u8(level).u32(attrID).u32(data.length).raw(data).u16(0); // ...data + 2-byte checksum
}

/** One length-prefixed STRING8 MAPI property block. */
export function mapiStringProp(propID: number, str: string): number[] {
  const w = new ByteWriter();
  w.u32(1); // property count
  w.u16(0x001e).u16(propID); // PT_STRING8
  const val = bytesOf(str);
  w.u32(1); // value count
  w.u32(val.length).raw(val);
  for (let i = 0; i < (4 - (val.length % 4)) % 4; i++) w.u8(0); // pad to 4
  return [...w.build()];
}
