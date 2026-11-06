import dotenv from 'dotenv';
dotenv.config();
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { PrismaClient } from '../dist/generated/prisma/client.js';
import { PrismaPg } from '../node_modules/@prisma/adapter-pg/dist/index.js';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

async function main() {
  console.log('Loading raw JSON files...');
  const rawProductsData = JSON.parse(await readFile(resolve('seed-data/raw/products-50-vendors.json'), 'utf8'));
  const rawVendorsData = JSON.parse(await readFile(resolve('seed-data/raw/vendors-50.json'), 'utf8'));

  console.log(`Found ${rawVendorsData.vendors.length} vendors and ${rawProductsData.products.length} products in raw data.`);

  // 1. Update Vendors
  console.log('--- Updating Vendors ---');
  let vendorsUpdated = 0;
  for (const v of rawVendorsData.vendors) {
    const cleanLogo = v.logo_or_avatar_url ? v.logo_or_avatar_url.split('?')[0] : null;
    const cleanCover = v.cover_image_url ? v.cover_image_url.split('?')[0] : null;

    // Find vendor by user fullName "[DEMO] VNDxxx" or contact email
    const user = await prisma.user.findFirst({
      where: {
        OR: [
          { email: v.contact_email },
          { fullName: `[DEMO] ${v.id}` }
        ]
      },
      include: { vendorProfile: true }
    });

    if (user && user.vendorProfile) {
      await prisma.vendorProfile.update({
        where: { id: user.vendorProfile.id },
        data: {
          logoUrl: cleanLogo,
          coverImageUrl: cleanCover
        }
      });

      // Update VendorApplication if exists
      await prisma.vendorApplication.updateMany({
        where: { vendorId: user.vendorProfile.id },
        data: {
          logoUrl: cleanLogo,
          coverImageUrl: cleanCover
        }
      });

      vendorsUpdated++;
    } else {
      console.warn(`Vendor not found for ${v.id} (${v.display_name})`);
    }
  }
  console.log(`Updated ${vendorsUpdated} vendors with public logo and cover image.`);

  // 2. Update Products
  console.log('--- Updating Products ---');
  let productsUpdated = 0;
  let totalImagesUpdated = 0;
  let totalImagesCreated = 0;

  for (const p of rawProductsData.products) {
    const importKey = `collected-demo:${p.product_id}`;
    const cleanMain = p.main_image ? p.main_image.split('?')[0] : null;
    const cleanExtras = (p.extra_images || []).map(img => img.split('?')[0]);

    const product = await prisma.product.findUnique({
      where: { importKey },
      include: {
        revisions: {
          orderBy: { revisionNumber: 'desc' },
          include: { images: { orderBy: { displayOrder: 'asc' } } }
        }
      }
    });

    if (!product || product.revisions.length === 0) {
      console.warn(`Product not found for ${importKey}`);
      continue;
    }

    const latestRevision = product.revisions[0];
    const existingImages = latestRevision.images;

    // Update or create main image
    if (cleanMain) {
      const mainImg = existingImages.find(i => i.isMain) || existingImages[0];
      if (mainImg) {
        await prisma.productImage.update({
          where: { id: mainImg.id },
          data: {
            storageKey: cleanMain,
            mimeType: 'image/jpeg',
            altText: p.product_name,
            isMain: true,
            displayOrder: 0
          }
        });
        totalImagesUpdated++;
      } else {
        await prisma.productImage.create({
          data: {
            id: randomUUID(),
            revisionId: latestRevision.id,
            storageKey: cleanMain,
            mimeType: 'image/jpeg',
            sizeBytes: 0,
            sha256Hash: createHash('sha256').update(cleanMain).digest('hex'),
            altText: p.product_name,
            isMain: true,
            displayOrder: 0
          }
        });
        totalImagesCreated++;
      }
    }

    // Handle extra images
    for (let idx = 0; idx < cleanExtras.length; idx++) {
      const extraUrl = cleanExtras[idx];
      const displayOrder = idx + 1;
      const existingExtra = existingImages.find(i => !i.isMain && i.displayOrder === displayOrder);

      if (existingExtra) {
        await prisma.productImage.update({
          where: { id: existingExtra.id },
          data: {
            storageKey: extraUrl,
            mimeType: 'image/jpeg',
            altText: `${p.product_name} - ảnh ${displayOrder}`,
            isMain: false,
            displayOrder
          }
        });
        totalImagesUpdated++;
      } else {
        await prisma.productImage.create({
          data: {
            id: randomUUID(),
            revisionId: latestRevision.id,
            storageKey: extraUrl,
            mimeType: 'image/jpeg',
            sizeBytes: 0,
            sha256Hash: createHash('sha256').update(extraUrl).digest('hex'),
            altText: `${p.product_name} - ảnh ${displayOrder}`,
            isMain: false,
            displayOrder
          }
        });
        totalImagesCreated++;
      }
    }

    productsUpdated++;
    if (productsUpdated % 50 === 0) {
      console.log(`Processed ${productsUpdated}/${rawProductsData.products.length} products...`);
    }
  }

  console.log(`Finished: ${productsUpdated} products processed.`);
  console.log(`Images: ${totalImagesUpdated} updated, ${totalImagesCreated} created.`);

  await prisma.$disconnect();
  await pool.end();
}

main().catch(err => {
  console.error('Update script failed:', err);
  process.exit(1);
});
