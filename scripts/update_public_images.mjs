import dotenv from 'dotenv';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import pg from 'pg';
import { PrismaClient } from '../dist/generated/prisma/client.js';
import { PrismaPg } from '@prisma/adapter-pg';
import { createDemoPng } from './demo-assets.mjs';
import { externalImageMetadata, updateProductPublicImages } from './lib/public-images.mjs';

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH ?? '.env.demo' });
if (process.env.NODE_ENV !== 'development' || process.env.DEMO_FIXTURES_ENABLED !== 'true'
  || new URL(process.env.DATABASE_URL).pathname !== '/kaggri_dev_demo') {
  throw new Error('Public image fixtures require the development kaggri_dev_demo database');
}
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({
  adapter: new PrismaPg(pool),
  // Demo Neon can need more than the default 5s for a product's image queries.
  transactionOptions: { maxWait: 10000, timeout: 30000 },
});

async function main() {
  const rawProducts = JSON.parse(await readFile(resolve('seed-data/raw/products-50-vendors.json'), 'utf8'));
  const rawVendors = JSON.parse(await readFile(resolve('seed-data/raw/vendors-50.json'), 'utf8'));
  const placeholderHash = createHash('sha256').update(createDemoPng()).digest('hex');
  const report = { vendorsUpdated: 0, productsUpdated: 0, skipped: 0, imagesUpdated: 0, imagesCreated: 0 };

  for (const source of rawVendors.vendors) {
    const user = await prisma.user.findUnique({
      where: { email: source.contact_email.trim().toLowerCase() }, include: { vendorProfile: true },
    });
    if (!user?.vendorProfile || user.role !== 'VENDOR' || user.fullName !== `[DEMO] ${source.id}`) continue;
    const data = {
      logoUrl: source.logo_or_avatar_url ? externalImageMetadata(source.logo_or_avatar_url).storageKey : null,
      coverImageUrl: source.cover_image_url ? externalImageMetadata(source.cover_image_url).storageKey : null,
    };
    await prisma.$transaction(async (tx) => {
      await tx.vendorProfile.update({ where: { id: user.vendorProfile.id }, data });
      await tx.vendorApplication.updateMany({ where: { vendorId: user.vendorProfile.id }, data });
    });
    report.vendorsUpdated++;
  }

  for (const source of rawProducts.products) {
    const result = await prisma.$transaction((tx) => updateProductPublicImages(tx, source, placeholderHash));
    if (result.skipped) report.skipped++;
    else report.productsUpdated++;
    report.imagesUpdated += result.updated;
    report.imagesCreated += result.created;
  }
  console.info(JSON.stringify(report, null, 2));
}

try {
  await main();
} catch (error) {
  console.error('Public image update failed:', error);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
  await pool.end();
}
