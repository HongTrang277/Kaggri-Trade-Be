import 'dotenv/config';
import { readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { plainToInstance } from 'class-transformer';
import { validateOrReject } from 'class-validator';
import { ProductContentDto } from '../src/modules/products/dto/product.dto.js';
import { LocalPrivateFileStorageService } from '../src/storage/local-private-file-storage.service.js';
import { detectAllowedFile, sha256, validateDetectedFileContent, type DetectedFile } from '../src/storage/file-validation.js';
import { VendorEligibilityService } from '../src/modules/vendor-eligibility/vendor-eligibility.service.js';
import type { PrismaService } from '../src/database/prisma.service.js';
import { parseProductRows } from '../src/modules/products/product-import.js';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { AccountStatus, ProductRevisionStatus, SaleUnit, VendorAgreementStatus, VendorApplicationStatus } from '../src/generated/prisma/enums.js';

type Mapping = Record<string, string>;
type Input = { importKey: string; vendorLabel: string; name: string; categorySlug: string; description: string; saleUnit: SaleUnit; unitPriceVnd: number; minimumOrderQuantity: number; originProvince?: string; currentStock?: number; preorderEnabled?: boolean; preorderLeadDays?: number; images?: string[] | string; [key: string]: unknown };
const required = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`${k} is required`); return v; };
const args = process.argv.slice(2); const dataPath = args[0]; const mappingPath = args[1];
if (!dataPath || !mappingPath) throw new Error('Usage: npm run db:import-products -- <products.json> <vendor-mapping.json>');
const products = parseProductRows(await readFile(dataPath, 'utf8'), dataPath.toLowerCase().endsWith('.csv')) as Input[];
const mapping = JSON.parse(await readFile(mappingPath, 'utf8')) as Mapping;
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: required('DATABASE_URL') }) });
const storage = new LocalPrivateFileStorageService(new ConfigService(process.env));
let created = 0; let skipped = 0; const errors: string[] = [];
try {
  for (const [row, item] of products.entries()) {
    const savedKeys: string[] = [];
    try {
      if (!item.importKey || !item.name || !item.vendorLabel || !item.categorySlug || !item.description || !Object.values(SaleUnit).includes(item.saleUnit) || !Number.isInteger(item.unitPriceVnd) || item.unitPriceVnd <= 0 || !(item.minimumOrderQuantity > 0)) throw new Error('invalid required product fields');
      const email = mapping[item.vendorLabel]?.toLowerCase(); if (!email) throw new Error(`missing vendor mapping for ${item.vendorLabel}`);
      const vendor = await prisma.vendorProfile.findFirst({ where: { user: { email, accountStatus: AccountStatus.ACTIVE }, applications: { some: { status: VendorApplicationStatus.APPROVED } }, agreements: { some: { status: VendorAgreementStatus.SIGNED } } } });
      if (!vendor) throw new Error(`mapped vendor ${email} is not eligible`);
      await new VendorEligibilityService(prisma as PrismaService).assertCanSell(vendor.userId);
      const existing = await prisma.product.findUnique({ where: { importKey: item.importKey } });
      if (existing) { if (existing.vendorId !== vendor.id) throw new Error('importKey belongs to another vendor'); skipped++; continue; }
      if (item.saleUnit !== SaleUnit.KG && !Number.isInteger(item.minimumOrderQuantity)) throw new Error('sale unit requires whole MOQ');
      if (!Number.isFinite(item.currentStock ?? 0) || (item.currentStock ?? 0) < 0 || (item.saleUnit !== SaleUnit.KG && !Number.isInteger(item.currentStock ?? 0))) throw new Error('invalid stock quantity');
      if (item.preorderEnabled && (!Number.isInteger(item.preorderLeadDays) || item.preorderLeadDays! <= 0)) throw new Error('invalid preorder lead days');
      const category = await prisma.category.findFirst({ where: { slug: item.categorySlug, isActive: true } }); if (!category) throw new Error(`unknown/inactive category ${item.categorySlug}`);
      const content: Record<string, unknown> = { categoryId: category.id };
      for (const key of ['name', 'description', 'saleUnit', 'unitPriceVnd', 'minimumOrderQuantity', 'originProvince', 'originDistrict', 'variety', 'grade', 'packagingDescription', 'storageCondition', 'shelfLifeDays', 'certificationClaims', 'attributes']) if (item[key] !== undefined && item[key] !== '') content[key] = item[key];
      await validateOrReject(plainToInstance(ProductContentDto, content), { whitelist: true, forbidNonWhitelisted: true });
      const filenames = Array.isArray(item.images) ? item.images : item.images ? item.images.split('|') : [];
      if (filenames.length > 5) throw new Error('maximum 5 images');
      const assets: Array<{ buffer: Buffer; detected: DetectedFile }> = [];
      for (const filename of filenames) {
        const root = await realpath(resolve(dirname(dataPath), 'images/products'));
        const path = await realpath(resolve(root, filename)); const rel = relative(root, path);
        if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('image path escapes controlled directory');
        const buffer = await readFile(path); const detected = detectAllowedFile(buffer);
        if (buffer.length > 5 * 1024 * 1024 || !detected || detected.mimeType === 'application/pdf' || !(await validateDetectedFileContent(buffer, detected))) throw new Error(`invalid image: ${filename}`);
        assets.push({ buffer, detected });
      }
      if (process.argv.includes('--dry-run')) { skipped++; continue; }
      const token = sha256(item.importKey).slice(0, 12).toUpperCase();
      await prisma.$transaction(async tx => {
        const product = await tx.product.create({ data: { vendorId: vendor.id, importKey: item.importKey, sku: `IMP-${token}`, slug: `${item.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${token.toLowerCase()}`, preorderEnabled: item.preorderEnabled ?? false, preorderLeadDays: item.preorderEnabled ? (item.preorderLeadDays ?? null) : null } });
        const revision = await tx.productRevision.create({ data: { ...content, productId: product.id, revisionNumber: 1, status: ProductRevisionStatus.DRAFT } as any });
        for (const [index, asset] of assets.entries()) {
          const stored = await storage.savePrivateFile(`products/${product.id}/${revision.id}`, asset.buffer, asset.detected.extension); savedKeys.push(stored.key);
          await tx.productImage.create({ data: { revisionId: revision.id, storageKey: stored.key, mimeType: asset.detected.mimeType, sizeBytes: stored.sizeBytes, sha256Hash: sha256(asset.buffer), displayOrder: index, isMain: index === 0 } });
        }
        const inventory = await tx.productInventory.create({ data: { productId: product.id, onHandQuantity: item.currentStock ?? 0 } });
        if (item.currentStock) await tx.inventoryAdjustment.create({ data: { inventoryId: inventory.id, actorUserId: vendor.userId, changeQuantity: item.currentStock, previousQuantity: 0, newQuantity: item.currentStock, reason: 'Development product import' } });
      }); created++;
    } catch (e) { for (const key of savedKeys) await storage.deleteTemporaryFile(key); errors.push(`row ${row + 1}: ${e instanceof Error ? e.message : JSON.stringify(e)}`); }
  }
} finally { await prisma.$disconnect(); }
console.info(JSON.stringify({ created, skipped, errors }, null, 2));
if (errors.length) process.exitCode = 1;
