// A second process for store-lock.test.ts: adds 1 to a counter document
// `count` times through the local store (bundled by the test), starting when
// it reads a line on stdin, so two of these overlap.
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const [bundle, dir, id, count] = process.argv.slice(2);
const { localCollection } = await import(pathToFileURL(bundle).href);
const docs = localCollection('lock-test', { local: { dir: () => dir } });

process.stdout.write('ready\n');
process.stdin.once('data', async () => {
  for (let i = 0; i < Number(count); i++) {
    await docs.update(id, (current) => String(Number(current?.toString() ?? '0') + 1));
  }
  process.exit(0);
});
