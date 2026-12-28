// `zlib` for pst-extractor: it only inflates the compressed blocks of OST 2013 files.
import { Unzlib } from "fflate";
import { Buffer } from "buffer";

/** Far past any message a server takes; a block that grows beyond it can't be imported. */
const MAX_INFLATED_BYTES = 256 * 1024 * 1024;
/** Deflate expands up to about a thousand times, so one step hands out at most about 8 MB. */
const STEP = 8 * 1024;

export function unzipSync(data: Uint8Array, limit = MAX_INFLATED_BYTES): Buffer {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const inflate = new Unzlib((chunk) => {
    length += chunk.length;
    if (length > limit) throw Object.assign(new RangeError("Compressed block is too large"), { name: "BlockTooLargeError" });
    chunks.push(chunk);
  });
  const input = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  for (let at = 0; at < input.length; at += STEP) inflate.push(input.subarray(at, at + STEP), at + STEP >= input.length);
  return Buffer.concat(chunks, length);
}

export default { unzipSync };
