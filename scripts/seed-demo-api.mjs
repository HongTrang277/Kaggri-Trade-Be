import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

for (const key of ['DATABASE_URL', 'DIRECT_URL']) if (new URL(process.env[key]).pathname !== '/kaggri_dev_demo') throw new Error('Demo fixtures require kaggri_dev_demo');
if (process.env.NODE_ENV !== 'development' || process.env.DEMO_FIXTURES_ENABLED !== 'true' || process.env.HOST !== '127.0.0.1') throw new Error('Development-only fixture guard failed');
const base = `http://127.0.0.1:${process.env.PORT || '3000'}`;
const checks = [];
async function api(method, path, body, token, expected = [200, 201]) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  if (body && !(body instanceof FormData)) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${base}/api/v1${path}`, { method, headers, ...(body ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}), signal: AbortSignal.timeout(30000) });
  const type = response.headers.get('content-type') || '';
  const payload = type.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer());
  if (!expected.includes(response.status)) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(payload?.error ?? payload).slice(0, 500)}`);
  checks.push({ method, path, status: response.status });
  return payload?.data ?? payload;
}
function ensure(value, message) { if (!value) throw new Error(message); }
const upload = (buffer, filename, fields = {}, mime = 'image/png') => {
  const form = new FormData(); for (const [key, value] of Object.entries(fields)) form.set(key, String(value));
  form.set('file', new Blob([buffer], { type: mime }), filename); return form;
};
// A deliberately artificial, locally generated PNG labelled DEMO; never presented as a crop photograph.
function demoPng() {
  const width = 320; const height = 180; const pixels = Buffer.alloc((width * 4 + 1) * height);
  const letters = ['11110/10001/10001/10001/10001/10001/11110', '11111/10000/10000/11110/10000/10000/11111', '10001/11011/10101/10101/10001/10001/10001', '01110/10001/10001/10001/10001/10001/01110'].map(v => v.split('/'));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * (width * 4 + 1) + 1 + x * 4;
    const gx = Math.floor((x - 64) / 8); const gy = Math.floor((y - 60) / 8);
    const white = gx >= 0 && gy >= 0 && gy < 7 && gx < 24 && letters[Math.floor(gx / 6)]?.[gy]?.[gx % 6] === '1';
    pixels[i] = white ? 255 : 18; pixels[i + 1] = white ? 255 : 105; pixels[i + 2] = white ? 255 : 83; pixels[i + 3] = 255;
  }
  const chunk = (name, data) => {
    const payload = Buffer.concat([Buffer.from(name), data]); let crc = 0xffffffff;
    for (const byte of payload) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0); }
    const size = Buffer.alloc(4); size.writeUInt32BE(data.length); const checksum = Buffer.alloc(4); checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([size, payload, checksum]);
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}
await mkdir('storage/demo', { recursive: true });
const image = demoPng(); await writeFile('storage/demo/demo-placeholder.png', image);
const pdf = await PDFDocument.create(); const page = pdf.addPage(); const font = await pdf.embedFont(StandardFonts.Helvetica);
page.drawText('DEMO FIXTURE - NO LEGAL VALIDITY', { x: 40, y: 750, size: 20, font, color: rgb(0.8, 0, 0) });
page.drawText('Synthetic onboarding evidence for isolated API development only.', { x: 40, y: 710, size: 12, font });
const document = Buffer.from(await pdf.save()); await writeFile('storage/demo/demo-document.pdf', document);
let manifest = { database: 'kaggri_dev_demo', synthetic: true, products: {} };
try { manifest = JSON.parse(await readFile('storage/demo/manifest.json', 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
ensure(manifest.database === 'kaggri_dev_demo' && manifest.synthetic, 'Invalid demo manifest');
const save = () => writeFile('storage/demo/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
for (const [role, email, fullName] of [['VENDOR', process.env.DEMO_VENDOR_EMAIL, '[DEMO] Vendor'], ['BUYER', process.env.DEMO_BUYER_EMAIL, '[DEMO] Buyer']]) {
  await api('POST', '/auth/register', { role, email, fullName, password: process.env.DEMO_PASSWORD, ...(role === 'BUYER' ? { buyerType: 'INDIVIDUAL' } : {}) }, null, [201, 409]);
}
const login = email => api('POST', '/auth/login', { email, password: process.env.DEMO_PASSWORD });
const admin = await login(process.env.ADMIN_EMAIL); const vendor = await login(process.env.DEMO_VENDOR_EMAIL); let buyer = await login(process.env.DEMO_BUYER_EMAIL);
const a = admin.accessToken; const v = vendor.accessToken;
await api('GET', '/auth/me', null, a); await api('GET', '/users/me', null, v);
await api('PATCH', '/users/me', { fullName: '[DEMO] Buyer for Swagger' }, buyer.accessToken);
const categories = JSON.parse(await readFile('seed-data/prepared/categories.json', 'utf8'));
let activeCategories = await api('GET', '/categories');
for (const category of categories) if (!activeCategories.some(c => c.slug === category.slug)) await api('POST', '/admin/categories', category, a);
activeCategories = await api('GET', '/categories');
let progress = await api('GET', '/vendor/onboarding', null, v);
if (!progress.application || ['DRAFT', 'NEEDS_INFORMATION'].includes(progress.application.status)) {
  await api('PATCH', '/vendor/onboarding', { businessType: 'INDIVIDUAL_PRODUCER', legalName: '[DEMO ONLY] Synthetic Farm', displayName: '[DEMO] Swagger Farm', contactPhone: '+999000000001', businessAddress: 'Development fixture address - not a real location', province: 'Demo province', district: 'Demo district', representativeName: '[DEMO] Vendor', businessDescription: 'Isolated demo fixture. No real producer or legal certification.' }, v);
  const docs = await api('GET', '/vendor/onboarding/documents', null, v);
  for (const type of ['REPRESENTATIVE_ID', 'FARM_OR_PRODUCER_EVIDENCE']) if (!docs.some(d => d.documentType === type)) await api('POST', '/vendor/onboarding/documents', upload(document, `DEMO-${type}.pdf`, { documentType: type }, 'application/pdf'), v);
  await api('POST', '/vendor/onboarding/submit', null, v);
  progress = await api('GET', '/vendor/onboarding', null, v);
}
if (['PENDING_REVIEW', 'APPROVED'].includes(progress.application.status)) await api('POST', `/admin/vendor-applications/${progress.application.id}/decision`, { decision: 'APPROVE', reason: 'DEVELOPMENT FIXTURE ONLY - no real identity or legal verification' }, a);
const agreements = await api('GET', '/vendor/agreements', null, v);
const agreement = agreements.find(x => x.status !== 'CANCELLED' && x.status !== 'EXPIRED'); ensure(agreement, 'No demo agreement');
let agreementDetail = await api('GET', `/vendor/agreements/${agreement.id}`, null, v);
for (const role of ['admin', 'vendor']) {
  const pending = role === 'admin' ? 'PENDING_PLATFORM_SIGNATURE' : 'PENDING_VENDOR_SIGNATURE';
  if (agreementDetail.status === pending) {
    const token = role === 'admin' ? a : v;
    const path = role === 'admin' ? `/admin/vendor-agreements/${agreement.id}` : `/vendor/agreements/${agreement.id}`;
    const intent = await api('POST', `${path}/signing-sessions`, null, token);
    await api('POST', `/${role}/signing-sessions/${intent.id}/complete`, upload(image, 'DEMO-SIGNATURE-NOT-REAL.png', { method: 'UPLOADED', expectedDocumentHash: intent.expectedDocumentHash, consent: true }), token);
    agreementDetail = await api('GET', `/vendor/agreements/${agreement.id}`, null, v);
  }
}
ensure((await api('GET', '/vendor/selling-eligibility', null, v)).eligible, 'Demo vendor is not eligible');
manifest.agreementId = agreement.id; manifest.applicationId = progress.application.id;
await api('GET', `/vendor/agreements/${agreement.id}/document`, null, v);
await api('GET', `/vendor/agreements/${agreement.id}/audit-trail`, null, v);
const source = JSON.parse(await readFile('seed-data/prepared/products.json', 'utf8'));
for (const [key, sourceId, mode] of [['published', 'SP0006', 'APPROVED'], ['draft', 'SP0001', 'DRAFT'], ['pending', 'SP0022', 'PENDING'], ['preorder', 'SP0033', 'APPROVED']]) {
  if (manifest.products[key]) { await api('GET', `/vendor/products/${manifest.products[key].id}`, null, v); continue; }
  const p = source.find(x => x.attributes.sourceProductId === sourceId); ensure(p, `Missing source ${sourceId}`);
  const category = activeCategories.find(c => c.slug === p.categorySlug); ensure(category, `Missing category ${p.categorySlug}`);
  const content = { name: `[DEMO] ${p.name}`, description: `${p.description} Illustration is an artificial DEMO placeholder.`, categoryId: category.id, saleUnit: p.saleUnit, unitPriceVnd: key === 'published' ? 32000 : p.unitPriceVnd, minimumOrderQuantity: p.minimumOrderQuantity, originProvince: p.originProvince, packagingDescription: p.packagingDescription, storageCondition: p.storageCondition, attributes: { ...p.attributes, syntheticVendorFixture: true, illustrationStatus: 'ARTIFICIAL_DEMO_PLACEHOLDER' } };
  const product = await api('POST', '/vendor/products', content, v);
  manifest.products[key] = { id: product.id, slug: product.slug, mode, sourceProductId: sourceId }; await save();
  const asset = await api('POST', `/vendor/products/${product.id}/images`, upload(image, 'DEMO-ILLUSTRATION.png', { altText: 'Artificial DEMO placeholder; not a product photograph' }), v);
  await api('PATCH', `/vendor/products/${product.id}/images/${asset.id}`, { altText: 'DEMO ONLY - synthetic illustration', isMain: true, displayOrder: 0 }, v);
  await api('GET', `/products/${product.id}/images/${asset.id}`, null, null, [404]);
  if (key !== 'preorder') await api('PATCH', `/vendor/products/${product.id}/inventory`, { changeQuantity: 100, reason: 'Initial DEMO stock - synthetic' }, v);
  await api('PATCH', `/vendor/products/${product.id}/preorder`, key === 'preorder' ? { preorderEnabled: true, preorderLeadDays: 3 } : { preorderEnabled: false }, v);
  if (mode !== 'DRAFT') {
    const revision = await api('POST', `/vendor/products/${product.id}/submit`, null, v);
    if (mode === 'APPROVED') await api('POST', `/admin/products/${product.id}/decision`, { revisionId: revision.id, decision: 'APPROVE', reason: 'DEMO product approval for isolated testing' }, a);
  }
}
const published = manifest.products.published;
let visible = await api('GET', `/products/${published.slug}`); ensure(visible.unitPriceVnd === 32000 || visible.unitPriceVnd === 39000, 'Unexpected public price');
ensure(visible.vendor.displayName === '[DEMO] Swagger Farm', 'Approved vendor display name was not propagated');
if (!manifest.priceRevisionTested) {
  await api('PATCH', `/vendor/products/${published.id}`, { unitPriceVnd: 39000 }, v);
  const pending = await api('POST', `/vendor/products/${published.id}/submit`, null, v);
  ensure((await api('GET', `/products/${published.slug}`)).unitPriceVnd === 32000, 'Pending price leaked');
  await api('GET', visible.images[0].url.replace('/api/v1', ''));
  await api('POST', `/admin/products/${published.id}/decision`, { revisionId: pending.id, decision: 'APPROVE' }, a);
  visible = await api('GET', `/products/${published.slug}`); ensure(visible.unitPriceVnd === 39000, 'Approved price did not publish');
  manifest.priceRevisionTested = true; await save();
}
const catalog = await api('GET', '/products'); ensure(catalog.pagination.total >= 2, 'Catalog must contain the two published base fixtures; bulk fixtures may add more');
await api('GET', '/products?availability=PREORDER_AVAILABLE');
await api('GET', '/products?minPrice=30000&sort=priceAsc');
await api('GET', `/products/${manifest.products.draft.slug}`, null, null, [404]);
await api('GET', `/products/${manifest.products.pending.slug}`, null, null, [404]);
ensure(!/"email"|"phone"|"businessAddress"|"representativeName"/.test(JSON.stringify(visible.vendor)), 'Private vendor data leaked');
await api('GET', '/vendor/products', null, v); await api('GET', `/vendor/products/${published.id}/revisions`, null, v);
await api('GET', `/vendor/products/${published.id}/inventory/history`, null, v);
await api('PATCH', `/vendor/products/${published.id}/inventory`, { changeQuantity: -101, reason: 'Expected rejection' }, v, [409]);
await api('PATCH', `/vendor/products/${published.id}/inventory`, { changeQuantity: 1, reason: 'forged reservation', reservedQuantity: 1 }, v, [400]);
await api('GET', '/admin/products', null, a); await api('GET', `/admin/products/${published.id}`, null, a);
await api('POST', '/vendor/products', {}, buyer.accessToken, [403]);
await api('GET', '/admin/products', null, v, [403]);
buyer = await api('POST', '/auth/refresh', { refreshToken: buyer.refreshToken });
await api('POST', '/auth/logout', null, buyer.accessToken);
const swagger = await fetch(`${base}/api/docs-json`).then(r => r.json());
ensure(swagger.paths['/api/v1/products'] && swagger.paths['/api/v1/auth/login'], 'Swagger routes missing');
manifest.lastVerified = new Date().toISOString(); await save();
await writeFile('storage/demo/api-checks.json', JSON.stringify({ database: manifest.database, synthetic: true, passed: checks.length, checks }, null, 2) + '\n');
console.info(JSON.stringify({ database: manifest.database, synthetic: true, apiChecksPassed: checks.length, products: manifest.products, credentialsFile: '.env.demo' }, null, 2));
