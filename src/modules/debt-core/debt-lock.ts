import { Prisma } from '../../generated/prisma/client.js';
import type { PrismaTransactionClient } from '../cart/contracts/checkout-quote.contract.js';

function normalizeSortedIds(ids: readonly string[]): string[] {
  return [...new Set(ids.filter((id) => id && id.trim().length > 0))].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
}

/**
 * Khóa hàng ngân sách tín dụng toàn sàn ('GLOBAL') theo thứ tự khóa cố định.
 */
export async function lockCreditBudget(tx: PrismaTransactionClient): Promise<void> {
  await tx.$executeRaw`SELECT "id" FROM "credit_budgets" WHERE "singletonKey" = 'GLOBAL' FOR UPDATE`;
}

/**
 * Khóa các bản ghi CreditAccount theo thứ tự UUID tăng dần để tránh deadlock.
 */
export async function lockCreditAccounts(
  tx: PrismaTransactionClient,
  accountIds: readonly string[],
): Promise<void> {
  const sorted = normalizeSortedIds(accountIds);
  if (sorted.length === 0) return;
  const uuidParams = sorted.map((id) => Prisma.sql`${id}::uuid`);
  await tx.$executeRaw`SELECT "id" FROM "credit_accounts" WHERE "id" IN (${Prisma.join(uuidParams)}) ORDER BY "id" ASC FOR UPDATE`;
}

/**
 * Khóa các bản ghi VendorOrder theo thứ tự UUID tăng dần.
 */
export async function lockVendorOrders(
  tx: PrismaTransactionClient,
  vendorOrderIds: readonly string[],
): Promise<void> {
  const sorted = normalizeSortedIds(vendorOrderIds);
  if (sorted.length === 0) return;
  const uuidParams = sorted.map((id) => Prisma.sql`${id}::uuid`);
  await tx.$executeRaw`SELECT "id" FROM "vendor_orders" WHERE "id" IN (${Prisma.join(uuidParams)}) ORDER BY "id" ASC FOR UPDATE`;
}

/**
 * Khóa các bản ghi Receivable theo thứ tự UUID tăng dần.
 */
export async function lockReceivables(
  tx: PrismaTransactionClient,
  receivableIds: readonly string[],
): Promise<void> {
  const sorted = normalizeSortedIds(receivableIds);
  if (sorted.length === 0) return;
  const uuidParams = sorted.map((id) => Prisma.sql`${id}::uuid`);
  await tx.$executeRaw`SELECT "id" FROM "receivables" WHERE "id" IN (${Prisma.join(uuidParams)}) ORDER BY "id" ASC FOR UPDATE`;
}

/**
 * Khóa các bản ghi Payable theo thứ tự UUID tăng dần.
 */
export async function lockPayables(
  tx: PrismaTransactionClient,
  payableIds: readonly string[],
): Promise<void> {
  const sorted = normalizeSortedIds(payableIds);
  if (sorted.length === 0) return;
  const uuidParams = sorted.map((id) => Prisma.sql`${id}::uuid`);
  await tx.$executeRaw`SELECT "id" FROM "payables" WHERE "id" IN (${Prisma.join(uuidParams)}) ORDER BY "id" ASC FOR UPDATE`;
}

/**
 * Khóa bản ghi Settlement trước khi tính toán, chốt kỳ hoặc lập lệnh chi.
 */
export async function lockSettlement(
  tx: PrismaTransactionClient,
  settlementId: string,
): Promise<void> {
  await tx.$executeRaw`SELECT "id" FROM "settlements" WHERE "id" = ${settlementId}::uuid FOR UPDATE`;
}
