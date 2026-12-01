import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { gunzipSync } from 'node:zlib';

const assets = [
  ['release/apply-pilot-bootstrap.mjs.gz.b64', 'scripts/apply-pilot-bootstrap.mjs'],
  ['release/bootstrap.integration.test.mjs.gz.b64', 'tests/bootstrap.integration.test.mjs'],
];

for (const [source, target] of assets) {
  const packed = (await readFile(source, 'utf8')).trim();
  if (!packed) throw new Error(`Missing release asset: ${source}`);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, gunzipSync(Buffer.from(packed, 'base64')));
}
console.log('Materialised first-run bootstrap code and regression test.');
