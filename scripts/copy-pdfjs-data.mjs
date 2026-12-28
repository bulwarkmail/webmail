// Copies what pdf.js reads while it draws a PDF into public/pdfjs/<version>/:
// the CJK character maps, stand-ins for fonts a file names without embedding
// them, and the decoders for JPEG 2000 and JBIG2 scans. lib/pdfjs.ts names the
// folder. QuickJS, which runs scripts inside PDFs, is left out.
//
//   node scripts/copy-pdfjs-data.mjs   (npm run build, npm run dev, npm run build:lite)

import { cpSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'node_modules', 'pdfjs-dist');

export function copyPdfjsData(target = path.join(root, 'public', 'pdfjs')) {
  const { version } = JSON.parse(readFileSync(path.join(source, 'package.json'), 'utf8'));
  rmSync(target, { recursive: true, force: true });
  for (const folder of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
    cpSync(path.join(source, folder), path.join(target, version, folder), {
      recursive: true,
      dereference: true,
      filter: (file) => !/quickjs/i.test(path.basename(file)),
    });
  }
  return version;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(`[copy-pdfjs-data] public/pdfjs/${copyPdfjsData()}`);
}
