import { createReadStream, createWriteStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { constants, createBrotliCompress, createGzip } from 'node:zlib';

const root = new URL('../dist/', import.meta.url);
const files = (await readdir(root, { recursive: true })).filter(name => /\.(?:html|js|css|svg|json)$/i.test(name));
let index = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  while (index < files.length) {
    const file = fileURLToPath(new URL(files[index++].replaceAll('\\', '/'), root));
    if ((await stat(file)).size < 1024) continue;
    await Promise.all([
      pipeline(createReadStream(file), createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }), createWriteStream(file + '.br')),
      pipeline(createReadStream(file), createGzip(), createWriteStream(file + '.gz')),
    ]);
  }
}));
