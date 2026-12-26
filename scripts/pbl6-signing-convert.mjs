// One-off: gives agreements and G3 debt agreements that were still waiting for an image signature a digital
// signing document. They restart at the vendor's step. Signed agreements are left as they are.
// Without --apply it only lists what would change.
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ensureSigningConfig, PBL6_SIGNING } from './lib/demo-signing.mjs';
import { buildChildProcessEnv, connectVerifiedDemoDb, loadValidatedDemoEnv, safeSummary } from './lib/pbl6-v2-env.mjs';

const apply = process.argv.includes('--apply');
if (apply) ensureSigningConfig(PBL6_SIGNING);
const envInfo = loadValidatedDemoEnv();
await (await connectVerifiedDemoDb(envInfo, { readonly: true })).end();
Object.assign(process.env, buildChildProcessEnv(envInfo));

const [{ AppModule }, { PrismaService }, { AgreementService }, { DebtAgreementSigningService }] = await Promise.all([
  import('../dist/app.module.js'), import('../dist/database/prisma.service.js'),
  import('../dist/modules/agreements/agreement.service.js'), import('../dist/modules/debt/services/debt-agreement-signing.service.js'),
]);
const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
try {
  const db = app.get(PrismaService);
  const [contracts, debts, signedWithImage, admin] = await Promise.all([
    db.vendorAgreement.findMany({ where: { signingDocument: null, status: { in: ['PENDING_VENDOR_SIGNATURE', 'PENDING_PLATFORM_SIGNATURE'] } }, select: { id: true, agreementNumber: true, status: true } }),
    db.debtAgreement.findMany({ where: { signingDocument: null, status: 'PENDING_SIGNATURE' }, select: { id: true, type: true, settlementId: true } }),
    db.vendorAgreement.count({ where: { signingDocument: null, status: 'SIGNED' } }),
    db.user.findUniqueOrThrow({ where: { email: envInfo._config.ADMIN_EMAIL }, select: { id: true } }),
  ]);
  const converted = { contracts: 0, debts: 0 };
  if (apply) {
    for (const { id } of contracts) converted.contracts += Number(await app.get(AgreementService).convertPendingToDigital(id, admin.id));
    for (const { id } of debts) converted.debts += Number(await app.get(DebtAgreementSigningService).convertPendingToDigital(id));
  }
  console.info(JSON.stringify({ environment: safeSummary(envInfo), mode: apply ? 'APPLY' : 'DRY_RUN', pending: { contracts, debts }, converted, keptAsImageSigned: signedWithImage }, null, 2));
} finally {
  await app.close();
}
