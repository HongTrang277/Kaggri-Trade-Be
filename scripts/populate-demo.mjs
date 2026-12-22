import 'reflect-metadata';
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { resolve, relative, isAbsolute } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { parse } from 'dotenv';
import { plainToInstance } from 'class-transformer';
import { validateOrReject } from 'class-validator';
import { NestFactory } from '@nestjs/core';
import { createDemoPng, createDemoDocument } from './demo-assets.mjs';
import { shouldRestoreDemoImage } from './lib/public-images.mjs';

const pbl6 = process.argv.includes('--pbl6');
const config = parse(await readFile(pbl6 ? '.env.pbl6-demo' : '.env.demo'));
const database = pbl6 ? 'kaggri_pbl6_demo' : 'kaggri_dev_demo';
if (pbl6 && [config.DATABASE_URL,config.DIRECT_URL].some(value => new URL(value).host !== '127.0.0.1:55436' || new URL(value).search)) throw Error('Invalid demo host');
for (const key of ['DATABASE_URL', 'DIRECT_URL']) if (new URL(config[key]).pathname !== '/'+database) throw new Error('Bulk fixtures require kaggri_dev_demo');
if (config.NODE_ENV !== 'development' || config.DEMO_FIXTURES_ENABLED !== 'true' || config.HOST !== '127.0.0.1') throw new Error('Development fixture guard failed');
Object.assign(process.env, config);
const vendorRows = JSON.parse(await readFile('seed-data/prepared/vendors.json', 'utf8'));
const productRows = JSON.parse(await readFile('seed-data/prepared/products.json', 'utf8'));
const scenarios = JSON.parse(await readFile('seed-data/prepared/inventory-scenarios.json', 'utf8'));
const categories = JSON.parse(await readFile('seed-data/prepared/categories.json', 'utf8'));
if (vendorRows.length !== 50 || productRows.length !== 285) throw new Error('Expected the reviewed 50-vendor/285-product synthetic dataset');
const reportDir = pbl6 ? 'storage/pbl6' : 'storage/demo';
await mkdir(reportDir, { recursive: true });
const photos = new Map(JSON.parse(await readFile('seed-data/prepared/image-sources.json','utf8')).map(row => [row.importKey,row.mainImage?.url]));
if (pbl6) {
  scenarios.length = 0;
  vendorRows.length = 15;
  const offers = productRows.filter(row => row.categorySlug !== 'agricultural-byproducts' && photos.get(row.importKey));
  categories.splice(0,categories.length,...categories.filter(c => c.slug !== 'agricultural-byproducts'));
  productRows.length = 0;
  for (const [index,vendor] of vendorRows.entries()) {
    const draft = vendor.applicationDraft;
    draft.displayName = draft.displayName.replace(/^\[.*?\] /,'');
    draft.businessDescription = draft.businessDescription.replace(/^\[.*?\] /,'');
    const own = offers.filter(row => row.vendorLabel === vendor.sourceVendorId);
    const related = offers.filter(row => own.some(product => product.categorySlug === row.categorySlug));
    const selected = new Map();
    for (const row of [...own,...related,...offers.slice(index*8),...offers]) {
      if (selected.has(row.name)) continue;
      const life = row.attributes.shelfLifeDescription?.match(/\d+/);
      const key = 'pbl6:'+vendor.sourceVendorId+':'+row.importKey;
      photos.set(key,photos.get(row.importKey));
      selected.set(row.name, {
        ...row, importKey:key, vendorLabel:vendor.sourceVendorId,
        description:row.description.replace(/^\[.*?\] /,''),
        ...(life && row.attributes.shelfLifeDescription.includes('ngày') ? {shelfLifeDays:Number(life[0])} : {}),
        currentStock:Math.max(500,row.currentStock), unitPriceVnd:row.unitPriceVnd+index*100
      });
      if (selected.size === 8) break;
    }
    productRows.push(...selected.values());
  }
}
const png = createDemoPng();
await writeFile(reportDir+'/demo-placeholder.png', png);
const pdf = await createDemoDocument();
const pngHash = createHash('sha256').update(png).digest('hex');
const file = (data, name, mime) => ({ buffer: data, size: data.length, originalname: name, mimetype: mime, fieldname: 'file' });
const evidence = { requestId: randomUUID(), ipAddress: '127.0.0.1', userAgent: 'Kaggri development fixture - NO LEGAL VALIDITY' };

const [{ AppModule }, { PrismaService }, { AuthService }, { VendorOnboardingService }, { AdminVendorReviewService }, { AgreementService }, { VendorEligibilityService }, { ProductsService }, { ProductContentDto }, { UpsertVendorApplicationDto }] = await Promise.all([
  import('../dist/app.module.js'), import('../dist/database/prisma.service.js'),
  import('../dist/modules/auth/auth.service.js'), import('../dist/modules/vendor-onboarding/vendor-onboarding.service.js'),
  import('../dist/modules/admin-vendor-review/admin-vendor-review.service.js'), import('../dist/modules/agreements/agreement.service.js'),
  import('../dist/modules/vendor-eligibility/vendor-eligibility.service.js'), import('../dist/modules/products/products.service.js'),
  import('../dist/modules/products/dto/product.dto.js'), import('../dist/modules/vendor-onboarding/dto/upsert-application.dto.js'),
]);
const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
const db = app.get(PrismaService); const auth = app.get(AuthService); const onboarding = app.get(VendorOnboardingService);
const review = app.get(AdminVendorReviewService); const agreements = app.get(AgreementService);
const eligibility = app.get(VendorEligibilityService); const products = app.get(ProductsService);
const report = { database, synthetic: true, mode: process.argv.includes('--images-only') ? 'IMAGES_ONLY' : 'POPULATE', vendorCreated: 0, vendorReady: 0, productCreated: 0, productExisting: 0, hydratedImages: 0, errors: [] };
const vendorMap = new Map();
const actor = async (email, password) => {
  const session = await auth.login({ email, password });
  const payload = JSON.parse(Buffer.from(session.accessToken.split('.')[1], 'base64url').toString('utf8'));
  return { ...session.user, sessionId: payload.sid };
};
async function pool(rows, concurrency, work) {
  let next = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    for (;;) { const index = next++; if (index >= rows.length) break; await work(rows[index], index); }
  }));
}
try {
  if (report.mode === 'POPULATE') {
  const admin = await actor(config.ADMIN_EMAIL, config.ADMIN_PASSWORD);
  if (admin.role !== 'ADMIN') throw new Error('Demo administrator is required');
  if (pbl6) {
    const {passwordHash} = await db.user.findUniqueOrThrow({where:{id:admin.id}});
    for (let i=0;i<=20;i++) {
      const email = i ? 'buyer'+i+'@pbl6.example' : 'operations@pbl6.example';
      await db.user.upsert({where:{email},update:{},create:{email,passwordHash,
        fullName:i ? 'Cửa hàng thực phẩm An Nhiên '+i : 'Điều hành Kaggri',role:i?'BUYER':'ADMIN',accountStatus:'ACTIVE'}});
    }
  }
  for (const category of categories) if (!await db.category.findUnique({ where: { slug: category.slug } })) await products.createCategory(category, admin.id);
  console.info('Preparing vendor workflows:',vendorRows.length);
  await pool(vendorRows, pbl6 ? 1 : 3, async row => {
    try {
      const expectedName = pbl6 ? row.applicationDraft.representativeName : `[DEMO] ${row.sourceVendorId}`;
      let user = await db.user.findUnique({ where: { email: row.email } });
      if (user && (user.role !== 'VENDOR' || !user.fullName.startsWith(expectedName))) throw new Error('Existing account is not owned by this fixture; refusing to modify');
      if (!user) { user = await auth.register({ email: row.email, password: config.DEMO_PASSWORD, fullName: expectedName, role: 'VENDOR' }); report.vendorCreated++; }
      const ready = await eligibility.getEligibility(user.id);
      if (!ready.eligible) {
        let progress = await onboarding.getProgress(user.id);
        if (progress.application?.status === 'REJECTED') throw new Error('Fixture was rejected; manual review required rather than silently replacing');
        if (!progress.application || ['DRAFT', 'NEEDS_INFORMATION'].includes(progress.application.status)) {
          const number = row.sourceVendorId.replace(/\D/g, '');
          const dto = { ...row.applicationDraft, contactPhone: `+99900000${number}`, district: `[DEMO ONLY] ${row.sourceVendorId}`, ...(row.applicationDraft.businessType !== 'INDIVIDUAL_PRODUCER' ? { registrationNumber: `DEMO-REG-${row.sourceVendorId}`, taxCode: `DEMO-TAX-${row.sourceVendorId}` } : {}) };
          await validateOrReject(plainToInstance(UpsertVendorApplicationDto, dto), { whitelist: true, forbidNonWhitelisted: true });
          await onboarding.upsert(user.id, dto);
          const existing = await onboarding.listDocuments(user.id);
          for (const type of onboarding.requiredDocuments(dto.businessType)) if (!existing.some(d => d.documentType === type)) await onboarding.uploadDocument(user.id, { documentType: type }, file(pdf, `DEMO-NO-LEGAL-VALIDITY-${type}.pdf`, 'application/pdf'));
          await onboarding.submit(user.id); progress = await onboarding.getProgress(user.id);
        }
        if (progress.application.status === 'PENDING_REVIEW') await review.decide(progress.application.id, admin.id, { decision: 'APPROVE', reason: 'Explicit development-only fixture; synthetic information and evidence, not a real verification' });
        if (pbl6) await agreements.ensureAgreement(progress.application.id, admin.id);
        let agreement = (await agreements.listForVendor(user.id)).find(x => !['CANCELLED', 'EXPIRED'].includes(x.status));
        if (!agreement) throw new Error('No fixture agreement exists');
        const vendorActor = await actor(row.email, config.DEMO_PASSWORD);
        for (const role of ['PLATFORM', 'VENDOR']) {
          const expected = role === 'PLATFORM' ? 'PENDING_PLATFORM_SIGNATURE' : 'PENDING_VENDOR_SIGNATURE';
          if (agreement.status === expected) {
            const signer = role === 'PLATFORM' ? admin : vendorActor;
            const session = await agreements.createSigningSession(signer, agreement.id, role, evidence);
            await agreements.completeSigning(signer, session.id, { method: 'UPLOADED', expectedDocumentHash: session.expectedDocumentHash, consent: true }, file(png, 'DEMO-NOT-A-REAL-SIGNATURE.png', 'image/png'), role, evidence);
            agreement = await agreements.detailForVendor(user.id, agreement.id);
          }
        }
      }
      await eligibility.assertCanSell(user.id);
      const profile = await db.vendorProfile.findUniqueOrThrow({ where: { userId: user.id } });
      vendorMap.set(row.sourceVendorId, { userId: user.id, vendorId: profile.id }); report.vendorReady++;
      console.info(`Vendor ${row.sourceVendorId}: ready (${report.vendorReady}/${vendorRows.length})`);
    } catch (error) { report.errors.push({ vendor: row.sourceVendorId, message: error instanceof Error ? error.message : JSON.stringify(error) }); console.info(`Vendor ${row.sourceVendorId}: failed`); }
  });
  if (report.errors.length) throw new Error('Vendor setup incomplete; see bulk report. Rerun resumes without deleting data.');
  if (pbl6) {
    const { SalesPaymentPolicyService } = await import('../dist/modules/debt-core/sales-payment-policy.service.js');
    const policies = app.get(SalesPaymentPolicyService);
    for (const {vendorId,userId} of vendorMap.values()) {
      if (await db.salesPaymentPolicyVersion.count({where:{vendorId}})) continue;
      await policies.updateVendorPaymentPolicy(userId,{
        receiptDepositMinBps:2000, partialCreditEnabled:true, partialMinUpfrontBps:3000,
        partialMaxTermDays:30, fullCreditEnabled:true, fullMaxTermDays:15
      });
    }
  }
  const bySlug = new Map((await products.listCategories()).map(c => [c.slug, c.id]));
  const modes = ['DRAFT', 'PENDING_REVIEW', 'NEEDS_CHANGES', 'REJECTED', 'HIDDEN', 'ARCHIVED'];
  console.info('Preparing offers:',productRows.length);
  await pool([...productRows, ...scenarios], 4, async (row, index) => {
    try {
      const owner = vendorMap.get(row.vendorLabel); if (!owner) throw new Error('Unknown fixture vendor');
      const mode = pbl6 ? (index >= 115 ? 'PENDING_REVIEW' : 'APPROVED') : index < 285 ? modes[(index + 1) % 30] ?? 'APPROVED' : 'APPROVED';
      let product = await db.product.findUnique({ where: { importKey: row.importKey }, include: { revisions: { include: { images: true }, orderBy: { revisionNumber: 'desc' } }, inventory: true } });
      if (product && product.vendorId !== owner.vendorId) throw new Error('Import key ownership mismatch');
      if (product) {
        const expectedStatus = ['HIDDEN', 'ARCHIVED'].includes(mode) ? 'APPROVED' : mode;
        const latest = product.revisions[0];
        if (!latest?.attributes?.developmentFixture) throw new Error('Existing import is not owned by the bulk fixture');
        if (pbl6 && latest.revisionNumber === 1 && latest.status === 'PENDING_REVIEW' && mode === 'APPROVED' && latest.images.length) {
          await products.decide(admin.id,product.id,{revisionId:latest.id,decision:'APPROVE',reason:'Duyệt dữ liệu PBL6'});
          report.productExisting++;
          return;
        }
        if (pbl6 && latest.images.length) { report.productExisting++; return; }
        if (latest.status !== expectedStatus || !latest.images.length || (['HIDDEN', 'ARCHIVED'].includes(mode) && product.visibility !== mode)) throw new Error('Existing fixture is incomplete or was edited; refusing to silently skip or overwrite it');
        report.productExisting++; return;
      }
      const content = {};
      for (const key of ['name', 'description', 'originProvince', 'originDistrict', 'variety', 'grade', 'packagingDescription', 'storageCondition', 'shelfLifeDays', 'saleUnit', 'unitPriceVnd', 'minimumOrderQuantity', 'certificationClaims', 'attributes']) if (row[key] !== undefined) content[key] = row[key];
      content.name = pbl6 ? row.name : `[DEMO] ${row.name}`;
      content.categoryId = bySlug.get(row.categorySlug);
      content.attributes = { ...row.attributes, developmentFixture: true, illustrationStatus: pbl6 ? 'ILLUSTRATION' : 'ARTIFICIAL_DEMO_PLACEHOLDER' };
      await validateOrReject(plainToInstance(ProductContentDto, content), { whitelist: true, forbidNonWhitelisted: true });
      await eligibility.assertCanSell(owner.userId);
      const hash = createHash('sha256').update(row.importKey).digest('hex').slice(0, 16);
      product = await db.$transaction(async tx => {
        const p = await tx.product.create({ data: { vendorId: owner.vendorId, importKey: row.importKey, sku: `${pbl6 ? 'KG' : 'DEMO'}-${hash.toUpperCase()}`, slug: `${row.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 140)}-${hash}` } });
        await tx.productRevision.create({ data: { ...content, productId: p.id, revisionNumber: 1 } });
        await tx.productInventory.create({ data: { productId: p.id } });
        return p;
      });
      if (pbl6) {
        const revision = await db.productRevision.findFirstOrThrow({where:{productId:product.id}});
        const url = photos.get(row.importKey);
        await db.productImage.create({data:{revisionId:revision.id, storageKey:url, mimeType:'image/jpeg', sizeBytes:0,
          sha256Hash:createHash('sha256').update(url).digest('hex'), altText:row.name,displayOrder:0,isMain:true}});
      } else await products.uploadImage(owner.userId, product.id, { altText: 'DEMO illustration, not a product photograph', isMain: true }, file(png, 'DEMO-ILLUSTRATION.png', 'image/png'));
      if (row.currentStock > 0) await products.adjustInventory(owner.userId, product.id, { changeQuantity: row.currentStock, reason: 'Initial stock from synthetic development dataset' });
      await products.preorder(owner.userId, product.id, { preorderEnabled: row.preorderEnabled, ...(row.preorderEnabled ? { preorderLeadDays: row.preorderLeadDays } : {}) });
      if (mode !== 'DRAFT') {
        const revision = await products.submit(owner.userId, product.id);
        if (mode !== 'PENDING_REVIEW') {
          await products.decide(admin.id, product.id, { revisionId: revision.id, decision: ['NEEDS_CHANGES', 'REJECTED'].includes(mode) ? mode === 'REJECTED' ? 'REJECT' : 'NEEDS_CHANGES' : 'APPROVE', reason: `[DEMO FIXTURE] ${mode}; not a real review` });
          if (['HIDDEN', 'ARCHIVED'].includes(mode)) await products.visibility(owner.userId, product.id, mode);
        }
      }
      report.productCreated++;
      if ((report.productCreated + report.productExisting) % 20 === 0) console.info(`Products: ${report.productCreated} created, ${report.productExisting} existing`);
    } catch (error) { report.errors.push({ product: row.importKey, message: error instanceof Error ? error.message : JSON.stringify(error) }); console.info(`Product ${row.importKey}: failed`); }
  });
  }
  // Shared DB + local file storage: restore only this known synthetic PNG on each developer machine.
  const root = resolve(config.PRIVATE_STORAGE_DIR || 'storage/demo/private');
  for (const image of await db.productImage.findMany({ where: { sha256Hash: pngHash } })) {
    if (!shouldRestoreDemoImage(image, pngHash)) continue;
    const path = resolve(root, image.storageKey); const rel = relative(root, path);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('Unsafe fixture storage key');
    try { await stat(path); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await mkdir(resolve(path, '..'), { recursive: true }); await writeFile(path, png, { flag: 'wx' }); report.hydratedImages++;
    }
  }
  report.counts = {
    users: await db.user.count(), vendors: await db.vendorProfile.count(), categories: await db.category.count(), products: await db.product.count(),
    importedProducts: await db.product.count({ where: { importKey: { startsWith: 'collected-demo:' } } }),
    scenarios: await db.product.count({ where: { importKey: { startsWith: 'scenario-demo:' } } }),
    publicCatalog: (await products.catalog({ page: 1, limit: 1 })).pagination.total,
  };
  report.revisionStatuses = await db.productRevision.groupBy({ by: ['status'], _count: { _all: true } });
  report.verifiedAt = new Date().toISOString();
} finally {

  await writeFile(reportDir+'/bulk-data-report.json', JSON.stringify(report, null, 2) + '\n');
  await app.close();
}
console.info(JSON.stringify(report, null, 2));
if (report.errors.length) process.exitCode = 1;
