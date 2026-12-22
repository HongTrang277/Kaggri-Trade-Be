import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {parse} from 'dotenv';
import pg from 'pg';

const config = parse(await readFile('.env.pbl6-demo'));
const url = new URL(config.DATABASE_URL);
if (url.host !== '127.0.0.1:55436' || url.pathname !== '/kaggri_pbl6_demo' || url.search ||
    config.DEMO_FIXTURES_ENABLED !== 'true' || config.PRIVATE_STORAGE_DIR !== 'storage/pbl6/private') throw Error('Demo only');
const allowed = new Set(JSON.parse(await readFile('seed-data/prepared/image-sources.json','utf8')).map(row=>row.mainImage?.url));
const client = new pg.Client({connectionString:url.href});
await client.connect();
try {
  await mkdir('storage/pbl6/private/catalog',{recursive:true});
  const {rows} = await client.query(`SELECT DISTINCT "storageKey" FROM product_images WHERE "storageKey" LIKE 'https://%'`);
  let cached = 0;
  async function cache() {
    while (rows.length) {
      const source = rows.pop().storageKey;
      if (!allowed.has(source) || new URL(source).hostname !== 'thumb.wikimedia.org') continue;
      try {
        const response = await fetch(source,{redirect:'error',signal:AbortSignal.timeout(12000)});
        const mime = response.headers.get('content-type');
        if (!response.ok || !['image/jpeg','image/png','image/webp'].includes(mime)) {
          await response.body?.cancel();
          continue;
        }
        const bytes = Buffer.from(await response.arrayBuffer());
        const hash = createHash('sha256').update(bytes).digest('hex');
        const key = 'catalog/'+hash;
        await writeFile('storage/pbl6/private/'+key,bytes);
        await client.query('UPDATE product_images SET "storageKey"=$1,"sizeBytes"=$2,"sha256Hash"=$3,"mimeType"=$4 WHERE "storageKey"=$5',
          [key,bytes.length,hash,mime,source]);
        cached++;
      } catch (error) { console.warn('Image cache:',error.message); }
    }
  }
  await cache();
  console.info('Cached images:',cached);
} finally { await client.end(); }
