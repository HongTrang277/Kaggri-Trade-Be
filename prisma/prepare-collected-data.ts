import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { prepareCollectedData } from '../src/modules/products/collected-data.js';

const root = resolve('seed-data');
const vendors = JSON.parse(await readFile(resolve(root, 'raw/vendors-50.json'), 'utf8'));
const products = JSON.parse(await readFile(resolve(root, 'raw/products-50-vendors.json'), 'utf8'));
const prepared = prepareCollectedData(vendors, products);
const output = resolve(root, 'prepared'); await mkdir(output, { recursive: true });
for (const [filename, data] of Object.entries({
  'vendors.json': prepared.vendors, 'products.json': prepared.products,
  'categories.json': prepared.categories, 'inventory-scenarios.json': prepared.scenarios,
  'vendor-mapping.json': prepared.vendorMapping, 'image-sources.json': prepared.imageSources,
  'data-quality-report.json': prepared.report,
})) await writeFile(resolve(output, filename), JSON.stringify(data, null, 2) + '\n');
console.info(JSON.stringify(prepared.report, null, 2));
