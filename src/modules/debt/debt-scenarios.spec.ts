import { ConfigService } from '@nestjs/config';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '../../common/errors/error-code.js';
import { Prisma } from '../../generated/prisma/client.js';
import {
  AccountStatus,
  BuyerType,
  CheckoutType,
  CreditAccountStatus,
  CreditApplicationStatus,
  CreditDueAnchor,
  CreditReservationStatus,
  DebtAdjustmentReasonCode,
  DebtAgreementStatus,
  DebtAgreementType,
  DebtAllocationStatus,
  DebtBucket,
  DebtCollectionStrategy,
  DebtHoldStatus,
  DebtLedgerEntryType,
  DebtPaymentMode,
  DebtPaymentPurpose,
  DebtPaymentStatus,
  DebtRecordStatus,
  DebtResponsibility,
  DebtType,
  ExtensionRequestStatus,
  OrderActorType,
  OrderFinancialStatus,
  ParentOrderStatus,
  PaymentAttemptStatus,
  PaymentStatus,
  PaymentSummaryStatus,
  PayoutStatus,
  ReservationStatus,
  SaleUnit,
  SettlementStatus,
  UserRole,
  VendorAgreementStatus,
  VendorOrderStatus,
  VendorRecoveryStatus,
} from '../../generated/prisma/enums.js';
import { CreditReservationService } from '../debt-core/credit-reservation.service.js';
import { CreditService } from '../debt-core/credit.service.js';
import { allocateProportionalVnd } from '../debt-core/debt-allocation.util.js';
import { SalesPaymentPolicyService } from '../debt-core/sales-payment-policy.service.js';
import type { CreateOrderDto } from '../orders/dto/create-order.dto.js';
import { DebtCheckoutService } from '../debt-core/debt-checkout.service.js';
import { OrderPaymentLifecycleHooks } from '../orders/contracts/order-payment-lifecycle.js';
import { PaymentIntegrationContractService } from '../orders/contracts/payment-integration.contract.js';
import { OrderExpiryService } from '../orders/services/order-expiry.service.js';
import { OrdersService } from '../orders/services/orders.service.js';
import { VendorOrdersService } from '../orders/services/vendor-orders.service.js';
import { SYSTEM_DEBT_ACTOR } from './debt.decorator.js';
import { DebtCollectionLotService } from './services/debt-collection-lot.service.js';
import { DebtCollectionService } from './services/debt-collection.service.js';
import { DebtExtensionReportService } from './services/debt-extension-report.service.js';
import { DebtHoldAdjustmentService } from './services/debt-hold-adjustment.service.js';
import { DebtJobsService } from './services/debt-jobs.service.js';
import { DebtLedgerService } from './services/debt-ledger.service.js';
import { DebtRecognitionService } from './services/debt-recognition.service.js';
import { DebtSettlementService } from './services/debt-settlement.service.js';

// Async mutex per resource key to serialize concurrent transactions in-memory (simulates Postgres advisory/row locks)
const lockQueues = new Map<string, Promise<void>>();
function acquireLockKey(key: string, heldLocks: string[]): Promise<void> {
  if (heldLocks.includes(key)) return Promise.resolve();
  const prev = lockQueues.get(key) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = () => {
      if (lockQueues.get(key) === next) {
        lockQueues.delete(key);
      }
      resolve();
    };
  });
  lockQueues.set(key, next);
  heldLocks.push(key);
  (heldLocks as any).__releases ??= [];
  (heldLocks as any).__releases.push(release);
  return prev;
}

function releaseAllTxLocks(heldLocks: string[]): void {
  const releases: Array<() => void> = (heldLocks as any).__releases ?? [];
  for (const rel of releases) rel();
}

vi.mock('../debt-core/debt-lock.js', () => ({
  lockCreditBudget: vi.fn((tx: any) => tx.__acquireLock('budget:GLOBAL')),
  lockCreditAccounts: vi.fn(async (tx: any, ids: string[]) => {
    for (const id of [...new Set(ids)].sort()) {
      await tx.__acquireLock(`ca:${id}`);
    }
  }),
  lockVendorOrders: vi.fn(async (tx: any, ids: string[]) => {
    for (const id of [...new Set(ids)].sort()) {
      await tx.__acquireLock(`vo:${id}`);
    }
  }),
  lockReceivables: vi.fn(async (tx: any, ids: string[]) => {
    for (const id of [...new Set(ids)].sort()) {
      await tx.__acquireLock(`ar:${id}`);
    }
  }),
  lockPayables: vi.fn(async (tx: any, ids: string[]) => {
    for (const id of [...new Set(ids)].sort()) {
      await tx.__acquireLock(`ap:${id}`);
    }
  }),
  lockSettlement: vi.fn((tx: any, id: string) => tx.__acquireLock(`set:${id}`)),
}));

vi.mock('../orders/services/order-lock.js', () => ({
  lockParentOrder: vi.fn((tx: any, id: string) => tx.__acquireLock(`po:${id}`)),
}));

/**
 * Stateful in-memory transactional Prisma harness for end-to-end & concurrency scenario testing.
 */
function createStatefulPrismaHarness() {
  let seq = 1;
  const uuid = (prefixNum: number) =>
    `00000000-0000-4000-8000-${String(prefixNum).padStart(12, '0')}`;
  const nextId = () => uuid(seq++);

  const store = {
    users: [] as any[],
    vendorProfiles: [] as any[],
    creditBudgets: [] as any[],
    creditApplications: [] as any[],
    creditAccounts: [] as any[],
    creditPolicyVersions: [] as any[],
    creditReservations: [] as any[],
    parentOrders: [] as any[],
    vendorOrders: [] as any[],
    orderItems: [] as any[],
    orderStatusHistory: [] as any[],
    orderIdempotencyRecords: [] as any[],
    carts: [] as any[],
    cartItems: [] as any[],
    payments: [] as any[],
    collectionLots: [] as any[],
    collectionLedgerEntries: [] as any[],
    paymentAllocations: [] as any[],
    paymentAttempts: [] as any[],
    receivables: [] as any[],
    payables: [] as any[],
    debtLedgerEntries: [] as any[],
    debtPayments: [] as any[],
    debtPaymentAllocations: [] as any[],
    debtHolds: [] as any[],
    debtAdjustments: [] as any[],
    vendorRecoveries: [] as any[],
    settlements: [] as any[],
    settlementItems: [] as any[],
    vendorPayouts: [] as any[],
    payoutAllocations: [] as any[],
    vendorBankAccounts: [] as any[],
    debtAgreements: [] as any[],
    extensionRequests: [] as any[],
    dueDateHistory: [] as any[],
    vendorAgreements: [] as any[],
    debtOutboxEvents: [] as any[],
    debtAuditEvents: [] as any[],
  };

  function cloneState() {
    return {
      users: store.users.map((r) => ({ ...r })),
      vendorProfiles: store.vendorProfiles.map((r) => ({ ...r })),
      creditBudgets: store.creditBudgets.map((r) => ({ ...r })),
      creditApplications: store.creditApplications.map((r) => ({ ...r })),
      creditAccounts: store.creditAccounts.map((r) => ({ ...r })),
      creditPolicyVersions: store.creditPolicyVersions.map((r) => ({ ...r })),
      creditReservations: store.creditReservations.map((r) => ({ ...r })),
      parentOrders: store.parentOrders.map((r) => ({ ...r })),
      vendorOrders: store.vendorOrders.map((r) => ({ ...r })),
      orderItems: store.orderItems.map((r) => ({ ...r })),
      orderStatusHistory: store.orderStatusHistory.map((r) => ({ ...r })),
      orderIdempotencyRecords: store.orderIdempotencyRecords.map((r) => ({ ...r })),
      carts: store.carts.map((r) => ({ ...r })),
      cartItems: store.cartItems.map((r) => ({ ...r })),
      payments: store.payments.map((r) => ({ ...r })),
      collectionLots: store.collectionLots.map((r) => ({ ...r })),
      collectionLedgerEntries: store.collectionLedgerEntries.map((r) => ({ ...r })),
      paymentAllocations: store.paymentAllocations.map((r) => ({ ...r })),
      paymentAttempts: store.paymentAttempts.map((r) => ({ ...r })),
      receivables: store.receivables.map((r) => ({ ...r })),
      payables: store.payables.map((r) => ({ ...r })),
      debtLedgerEntries: store.debtLedgerEntries.map((r) => ({ ...r })),
      debtPayments: store.debtPayments.map((r) => ({ ...r })),
      debtPaymentAllocations: store.debtPaymentAllocations.map((r) => ({ ...r })),
      debtHolds: store.debtHolds.map((r) => ({ ...r })),
      debtAdjustments: store.debtAdjustments.map((r) => ({ ...r })),
      vendorRecoveries: store.vendorRecoveries.map((r) => ({ ...r })),
      settlements: store.settlements.map((r) => ({ ...r })),
      settlementItems: store.settlementItems.map((r) => ({ ...r })),
      vendorPayouts: store.vendorPayouts.map((r) => ({ ...r })),
      payoutAllocations: store.payoutAllocations.map((r) => ({ ...r })),
      vendorBankAccounts: store.vendorBankAccounts.map((r) => ({ ...r })),
      debtAgreements: store.debtAgreements.map((r) => ({ ...r })),
      extensionRequests: store.extensionRequests.map((r) => ({ ...r })),
      dueDateHistory: store.dueDateHistory.map((r) => ({ ...r })),
      vendorAgreements: store.vendorAgreements.map((r) => ({ ...r })),
      debtOutboxEvents: store.debtOutboxEvents.map((r) => ({ ...r })),
      debtAuditEvents: store.debtAuditEvents.map((r) => ({ ...r })),
    };
  }

  function restoreState(snapshot: typeof store) {
    (Object.keys(store) as Array<keyof typeof store>).forEach((k) => {
      store[k].splice(0, store[k].length, ...snapshot[k]);
    });
  }

  function matchesWhere(row: any, where: any): boolean {
    if (!where) return true;
    for (const [k, v] of Object.entries(where)) {
      if (v === undefined) continue;
      if (k === 'OR' && Array.isArray(v)) {
        if (!v.some((sub) => matchesWhere(row, sub))) return false;
        continue;
      }
      if (k === 'AND' && Array.isArray(v)) {
        if (!v.every((sub) => matchesWhere(row, sub))) return false;
        continue;
      }
      // Relation filters
      if (k === 'vendorOrder' && row.vendorOrderId) {
        const vo = store.vendorOrders.find((x) => x.id === row.vendorOrderId);
        if (!vo || !matchesWhere(vo, v)) return false;
        continue;
      }
      if (k === 'parentOrder' && row.parentOrderId) {
        const po = store.parentOrders.find((x) => x.id === row.parentOrderId);
        if (!po || !matchesWhere(po, v)) return false;
        continue;
      }
      if (k === 'debtPayment' && row.debtPaymentId) {
        const dp = store.debtPayments.find((x) => x.id === row.debtPaymentId);
        if (!dp || !matchesWhere(dp, v)) return false;
        continue;
      }
      if (k === 'receivable' && row.receivableId) {
        const rec = store.receivables.find((x) => x.id === row.receivableId);
        if (!rec || !matchesWhere(rec, v)) return false;
        continue;
      }
      if (k === 'settlement' && row.settlementId) {
        const set = store.settlements.find((x) => x.id === row.settlementId);
        if (!set || !matchesWhere(set, v)) return false;
        continue;
      }
      if (k === 'reservations') {
        const res = row._orderItemReservations ?? [];
        if ((v as any).none && res.some((r: any) => matchesWhere(r, (v as any).none))) {
          return false;
        }
        continue;
      }
      if (v && typeof v === 'object' && !(v instanceof Date)) {
        const ops = v as Record<string, any>;
        if ('in' in ops && !ops.in.includes(row[k])) return false;
        if ('notIn' in ops && ops.notIn.includes(row[k])) return false;
        if ('not' in ops && row[k] === ops.not) return false;
        if ('gt' in ops && !(row[k] > ops.gt)) return false;
        if ('gte' in ops && !(row[k] >= ops.gte)) return false;
        if ('lt' in ops && !(row[k] < ops.lt)) return false;
        if ('lte' in ops && !(row[k] <= ops.lte)) return false;
        if ('is' in ops) {
          // payment relation check on parentOrder
          const payment = store.payments.find((p) => p.parentOrderId === row.id) ?? null;
          if (ops.is === null && payment !== null) return false;
          if (ops.is !== null && (!payment || !matchesWhere(payment, ops.is))) return false;
        }
        if ('none' in ops) {
          const attempts = store.paymentAttempts.filter((a) => a.paymentId === row.id);
          if (attempts.some((a) => matchesWhere(a, ops.none))) return false;
        }
      } else {
        if (v instanceof Date) {
          if (!(row[k] instanceof Date) || row[k].getTime() !== v.getTime()) return false;
        } else if (row[k] !== v) {
          return false;
        }
      }
    }
    return true;
  }

  function applyUpdateData(row: any, data: any) {
    const next = { ...row };
    for (const [k, v] of Object.entries(data)) {
      if (v === undefined) continue;
      if (v && typeof v === 'object' && !(v instanceof Date) && ('increment' in v || 'decrement' in v)) {
        const ops = v as { increment?: any; decrement?: any };
        if (ops.increment !== undefined) {
          next[k] = typeof next[k] === 'bigint' ? next[k] + BigInt(ops.increment) : next[k] + ops.increment;
        }
        if (ops.decrement !== undefined) {
          next[k] = typeof next[k] === 'bigint' ? next[k] - BigInt(ops.decrement) : next[k] - ops.decrement;
        }
      } else {
        next[k] = v;
      }
    }
    next.updatedAt = new Date();
    return next;
  }

  function sortRows(rows: any[], orderBy: any): any[] {
    if (!orderBy) return rows;
    const specs = Array.isArray(orderBy) ? orderBy : [orderBy];
    return [...rows].sort((a, b) => {
      for (const spec of specs) {
        const [field, dir] = Object.entries(spec)[0]!;
        const av = a[field];
        const bv = b[field];
        let cmp = 0;
        if (av instanceof Date && bv instanceof Date) cmp = av.getTime() - bv.getTime();
        else if (typeof av === 'bigint' && typeof bv === 'bigint') cmp = av < bv ? -1 : av > bv ? 1 : 0;
        else if (av < bv) cmp = -1;
        else if (av > bv) cmp = 1;
        if (cmp !== 0) return dir === 'desc' ? -cmp : cmp;
      }
      return 0;
    });
  }

  function hydrate(tableName: string, row: any, include: any): any {
    if (!row) return row;
    const res = { ...row };
    if (!include) return res;

    if (tableName === 'creditAccounts') {
      if (include.activePolicyVersion) {
        res.activePolicyVersion =
          store.creditPolicyVersions.find((p) => p.id === row.activePolicyVersionId) ?? null;
      }
      if (include.policyVersions) {
        res.policyVersions = sortRows(
          store.creditPolicyVersions.filter((p) => p.accountId === row.id),
          include.policyVersions.orderBy ?? { versionNo: 'desc' },
        );
      }
      if (include.buyer) {
        res.buyer = store.users.find((u) => u.id === row.buyerId) ?? null;
      }
    } else if (tableName === 'creditApplications') {
      if (include.approvedPolicy) {
        res.approvedPolicy =
          store.creditPolicyVersions.find((p) => p.id === row.approvedPolicyId) ?? null;
      }
      if (include.buyer) {
        res.buyer = store.users.find((u) => u.id === row.buyerId) ?? null;
      }
    } else if (tableName === 'parentOrders') {
      if (include.vendorOrders) {
        const vos = store.vendorOrders.filter((v) => v.parentOrderId === row.id);
        res.vendorOrders = vos.map((vo) => hydrate('vendorOrders', vo, include.vendorOrders.include));
      }
      if (include.payment) {
        const pay = store.payments.find((p) => p.parentOrderId === row.id) ?? null;
        if (pay && include.payment.select?.attempts) {
          res.payment = {
            ...pay,
            attempts: store.paymentAttempts.filter(
              (a) => a.paymentId === pay.id && matchesWhere(a, include.payment.select.attempts.where),
            ),
          };
        } else {
          res.payment = pay;
        }
      }
    } else if (tableName === 'vendorOrders') {
      if (include.parentOrder) {
        res.parentOrder = store.parentOrders.find((p) => p.id === row.parentOrderId) ?? null;
      }
      if (include.vendor) {
        res.vendor = store.vendorProfiles.find((v) => v.id === row.vendorId) ?? null;
      }
      if (include.items) {
        const items = store.orderItems.filter((i) => i.vendorOrderId === row.id);
        const resWhere =
          typeof include.items === 'object' && include.items.include?.reservations?.where;
        res.items = items.map((it) => ({
          ...it,
          reservations: resWhere
            ? (it._orderItemReservations ?? []).filter((r: any) => matchesWhere(r, resWhere))
            : (it._orderItemReservations ?? []),
        }));
      }
      if (include.creditReservations) {
        const where = include.creditReservations.where;
        let crs = store.creditReservations.filter(
          (c) => c.vendorOrderId === row.id && matchesWhere(c, where),
        );
        if (include.creditReservations.orderBy) {
          crs = sortRows(crs, include.creditReservations.orderBy);
        }
        res.creditReservations = crs;
      }
    } else if (tableName === 'creditReservations') {
      if (include.vendorOrder || include?.select?.vendorOrder) {
        res.vendorOrder = store.vendorOrders.find((v) => v.id === row.vendorOrderId) ?? null;
      }
    } else if (tableName === 'paymentAllocations') {
      if (include.payment) res.payment = store.payments.find((payment) => payment.id === row.paymentId) ?? null;
    } else if (tableName === 'collectionLots') {
      if (include.payable) res.payable = store.payables.find((payable) => payable.collectionLotId === row.id) ?? null;
    } else if (tableName === 'receivables') {
      if (include.creditorVendor) res.creditorVendor = store.vendorProfiles.find((vendor) => vendor.id === row.creditorVendorId);
      if (include.vendorOrder) {
        res.vendorOrder = store.vendorOrders.find((v) => v.id === row.vendorOrderId) ?? null;
      }
      if (include.allocations) {
        res.allocations = store.debtPaymentAllocations
          .filter((a) => a.receivableId === row.id)
          .map((a) => ({
            ...a,
            debtPayment: store.debtPayments.find((dp) => dp.id === a.debtPaymentId) ?? null,
          }));
      }
      if (include.adjustments) {
        res.adjustments = store.debtAdjustments.filter((a) => a.receivableId === row.id);
      }
      if (include.dueDateHistory) {
        res.dueDateHistory = store.dueDateHistory.filter((d) => d.receivableId === row.id);
      }
    } else if (tableName === 'debtPayments') {
      if (include.allocations) {
        res.allocations = sortRows(
          store.debtPaymentAllocations.filter((a) => a.debtPaymentId === row.id),
          include.allocations.orderBy,
        );
      }
    } else if (tableName === 'debtAdjustments') {
      if (include.vendorRecovery) {
        res.vendorRecovery =
          store.vendorRecoveries.find((vr) => vr.sourceAdjustmentId === row.id) ?? null;
      }
    } else if (tableName === 'settlements') {
      if (include.items) {
        const itemInc = include.items.include;
        res.items = sortRows(
          store.settlementItems.filter((i) => i.settlementId === row.id),
          include.items.orderBy,
        ).map((item) => {
          const out: any = { ...item };
          if (itemInc?.payable) {
            const payable = store.payables.find((p) => p.id === item.payableId);
            out.payable = payable ? { ...payable, collectionLot: store.collectionLots.find((lot) => lot.id === payable.collectionLotId) ?? null } : null;
          }
          if (itemInc?.holds) {
            out.holds = store.debtHolds.filter(
              (h) =>
                (h.settlementItemId === item.id || h.payableId === item.payableId) &&
                h.settlementItemId === item.id &&
                matchesWhere(h, itemInc.holds.where),
            );
          }
          if (itemInc?.payoutAllocations) {
            out.payoutAllocations = store.payoutAllocations
              .filter((pa) => pa.settlementItemId === item.id)
              .map((pa) => ({
                ...pa,
                payout: store.vendorPayouts.find((vp) => vp.id === pa.payoutId) ?? null,
              }));
          }
          return out;
        });
      }
      if (include.payouts) {
        res.payouts = store.vendorPayouts
          .filter((p) => p.settlementId === row.id)
          .map((p) => ({
            ...p,
            bankAccountSnapshot:
              store.vendorBankAccounts.find((b) => b.id === p.bankAccountSnapshotId) ?? null,
          }));
      }
      if (include.debtAgreements) {
        res.debtAgreements = store.debtAgreements.filter((g) => g.settlementId === row.id);
      }
    } else if (tableName === 'settlementItems') {
      if (include.payoutAllocations) {
        res.payoutAllocations = store.payoutAllocations.filter(
          (pa) => pa.settlementItemId === row.id && matchesWhere(pa, include.payoutAllocations.where),
        );
      }
      if (include.holds) {
        res.holds = store.debtHolds.filter(
          (h) => h.settlementItemId === row.id && matchesWhere(h, include.holds.where),
        );
      }
    } else if (tableName === 'vendorPayouts') {
      if (include.bankAccountSnapshot) {
        res.bankAccountSnapshot =
          store.vendorBankAccounts.find((b) => b.id === row.bankAccountSnapshotId) ?? null;
      }
      if (include.allocations) {
        const allocInc = include.allocations.include;
        res.allocations = sortRows(
          store.payoutAllocations.filter((a) => a.payoutId === row.id),
          include.allocations.orderBy,
        ).map((a) => {
          const out: any = { ...a };
          if (allocInc?.settlementItem) {
            const si = store.settlementItems.find((s) => s.id === a.settlementItemId) ?? null;
            out.settlementItem = si
              ? {
                  ...si,
                  payable: allocInc.settlementItem.include?.payable
                    ? store.payables.find((p) => p.id === si.payableId) ?? null
                    : undefined,
                }
              : null;
          }
          return out;
        });
      }
      if (include.settlement) {
        const set = store.settlements.find((s) => s.id === row.settlementId) ?? null;
        res.settlement = set ? hydrate('settlements', set, include.settlement.include) : null;
      }
    } else if (tableName === 'extensionRequests') {
      if (include.receivable) {
        res.receivable = store.receivables.find((r) => r.id === row.receivableId) ?? null;
      }
    } else if (tableName === 'vendorAgreements') {
      res.template = row.template ?? { version: '1.0' };
    }

    return res;
  }

  function makeRepo(
    tableName: keyof typeof store,
    uniqueKeys: Array<string | string[]> = [],
    undoLog?: Array<() => void>,
  ) {
    const arr = () => store[tableName] as any[];

    const matchUnique = (row: any, where: any): boolean => {
      if (where.id !== undefined) return row.id === where.id;
      for (const uk of uniqueKeys) {
        if (typeof uk === 'string') {
          if (where[uk] !== undefined) return row[uk] === where[uk];
        } else {
          const compKey = uk.join('_');
          if (where[compKey]) {
            return uk.every((f) => row[f] === where[compKey][f]);
          }
        }
      }
      return matchesWhere(row, where);
    };

    return {
      findUnique: vi.fn(async ({ where, include, select }: any) => {
        const found = arr().find((r) => matchUnique(r, where)) ?? null;
        if (!found) return null;
        return hydrate(tableName, found, include ?? select);
      }),
      findUniqueOrThrow: vi.fn(async (args: any) => {
        const found = arr().find((r) => matchUnique(r, args.where));
        if (!found) throw new Error(`NotFound in ${tableName}: ${JSON.stringify(args.where)}`);
        return hydrate(tableName, found, args.include ?? args.select);
      }),
      findFirst: vi.fn(async ({ where, orderBy, include, select }: any = {}) => {
        let rows = arr().filter((r) => matchesWhere(r, where));
        rows = sortRows(rows, orderBy);
        const first = rows[0] ?? null;
        return first ? hydrate(tableName, first, include ?? select) : null;
      }),
      findMany: vi.fn(async ({ where, orderBy, include, skip, take, select }: any = {}) => {
        let rows = arr().filter((r) => matchesWhere(r, where));
        rows = sortRows(rows, orderBy);
        if (skip !== undefined || take !== undefined) {
          const s = skip ?? 0;
          rows = rows.slice(s, take !== undefined ? s + take : undefined);
        }
        return rows.map((r) => hydrate(tableName, r, include ?? select));
      }),
      count: vi.fn(async ({ where }: any = {}) => arr().filter((r) => matchesWhere(r, where)).length),
      create: vi.fn(async ({ data, include }: any) => {
        const now = new Date();
        // Check simple unique constraints
        for (const uk of uniqueKeys) {
          if (typeof uk === 'string' && data[uk] !== undefined) {
            if (arr().some((r) => r[uk] === data[uk])) {
              const err: any = new Error(`Unique constraint failed on ${tableName}.${uk}`);
              err.code = 'P2002';
              throw err;
            }
          } else if (Array.isArray(uk)) {
            if (arr().some((r) => uk.every((f) => r[f] === data[f]))) {
              const err: any = new Error(`Unique constraint failed on ${tableName}.${uk.join('_')}`);
              err.code = 'P2002';
              throw err;
            }
          }
        }

        const record: any = {
          id: data.id ?? nextId(),
          version: 0,
          createdAt: now,
          updatedAt: now,
          ...data,
        };

        // Nested create handling for debtPayment.allocations and vendorPayout.allocations
        if (tableName === 'debtPayments' && data.allocations?.create) {
          delete record.allocations;
          arr().push(record);
          undoLog?.push(() => {
            const idx = arr().findIndex((x) => x.id === record.id);
            if (idx !== -1) arr().splice(idx, 1);
          });
          for (const a of data.allocations.create) {
            const allocRec = {
              id: nextId(),
              debtPaymentId: record.id,
              createdAt: now,
              updatedAt: now,
              ...a,
            };
            store.debtPaymentAllocations.push(allocRec);
            undoLog?.push(() => {
              const idx = store.debtPaymentAllocations.findIndex((x) => x.id === allocRec.id);
              if (idx !== -1) store.debtPaymentAllocations.splice(idx, 1);
            });
          }
          return hydrate(tableName, record, include);
        }

        if (tableName === 'vendorPayouts' && data.allocations?.create) {
          delete record.allocations;
          arr().push(record);
          undoLog?.push(() => {
            const idx = arr().findIndex((x) => x.id === record.id);
            if (idx !== -1) arr().splice(idx, 1);
          });
          for (const a of data.allocations.create) {
            const allocRec = {
              id: nextId(),
              payoutId: record.id,
              createdAt: now,
              updatedAt: now,
              ...a,
            };
            store.payoutAllocations.push(allocRec);
            undoLog?.push(() => {
              const idx = store.payoutAllocations.findIndex((x) => x.id === allocRec.id);
              if (idx !== -1) store.payoutAllocations.splice(idx, 1);
            });
          }
          return hydrate(tableName, record, include);
        }

        arr().push(record);
        undoLog?.push(() => {
          const idx = arr().findIndex((x) => x.id === record.id);
          if (idx !== -1) arr().splice(idx, 1);
        });
        return hydrate(tableName, record, include);
      }),
      update: vi.fn(async ({ where, data, include }: any) => {
        const idx = arr().findIndex((r) => matchUnique(r, where));
        if (idx === -1) throw new Error(`Update target not found in ${tableName}`);
        const prev = { ...arr()[idx] };
        const updated = applyUpdateData(arr()[idx], data);
        arr()[idx] = updated;
        undoLog?.push(() => {
          const curIdx = arr().findIndex((r) => r.id === prev.id);
          if (curIdx !== -1) arr()[curIdx] = prev;
        });
        return hydrate(tableName, updated, include);
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        for (let i = 0; i < arr().length; i++) {
          if (matchesWhere(arr()[i], where)) {
            const prev = { ...arr()[i] };
            arr()[i] = applyUpdateData(arr()[i], data);
            undoLog?.push(() => {
              const curIdx = arr().findIndex((r) => r.id === prev.id);
              if (curIdx !== -1) arr()[curIdx] = prev;
            });
            count++;
          }
        }
        return { count };
      }),
      deleteMany: vi.fn(async ({ where }: any = {}) => {
        const before = arr().length;
        const removed = arr().filter((r) => matchesWhere(r, where));
        const kept = arr().filter((r) => !matchesWhere(r, where));
        arr().splice(0, arr().length, ...kept);
        undoLog?.push(() => {
          arr().push(...removed);
        });
        return { count: before - kept.length };
      }),
      aggregate: vi.fn(async ({ where, _sum }: any) => {
        const rows = arr().filter((r) => matchesWhere(r, where));
        const sumResult: Record<string, any> = {};
        if (_sum) {
          for (const field of Object.keys(_sum)) {
            const total = rows.reduce((acc, r) => acc + (r[field] ?? 0n), 0n);
            sumResult[field] = rows.length === 0 ? null : total;
          }
        }
        return { _sum: sumResult };
      }),
      groupBy: vi.fn(async ({ by, where, _sum }: any) => {
        const rows = arr().filter((r) => matchesWhere(r, where));
        const keyField = by[0];
        const map = new Map<string, bigint>();
        for (const r of rows) {
          const key = r[keyField];
          const sumField = Object.keys(_sum)[0]!;
          map.set(key, (map.get(key) ?? 0n) + (r[sumField] ?? 0n));
        }
        const sumField = Object.keys(_sum)[0]!;
        return Array.from(map.entries()).map(([k, val]) => ({
          [keyField]: k,
          _sum: { [sumField]: val },
        }));
      }),
    };
  }

  function buildClient(
    acquireLockFn?: (key: string) => Promise<void>,
    undoLog?: Array<() => void>,
  ) {
    return {
      __acquireLock: acquireLockFn ?? (() => Promise.resolve()),
      $queryRaw: vi.fn().mockResolvedValue([]),
      $executeRaw: vi.fn().mockResolvedValue(1),
      user: makeRepo('users', ['id', 'email'], undoLog),
      vendorProfile: makeRepo('vendorProfiles', ['id', 'userId'], undoLog),
      creditBudget: makeRepo('creditBudgets', ['id', 'singletonKey'], undoLog),
      creditApplication: makeRepo('creditApplications', ['id'], undoLog),
      creditAccount: makeRepo('creditAccounts', ['id', ['buyerId', 'vendorId']], undoLog),
      collectionLot: makeRepo('collectionLots', ['id'], undoLog),
      collectionLedgerEntry: makeRepo('collectionLedgerEntries', ['idempotencyKey'], undoLog),
      paymentAllocation: makeRepo('paymentAllocations', ['id'], undoLog),
      creditPolicyVersion: makeRepo('creditPolicyVersions', ['id', ['accountId', 'versionNo']], undoLog),
      creditReservation: makeRepo('creditReservations', ['id', 'sourceKey'], undoLog),
      parentOrder: makeRepo('parentOrders', ['id', 'orderNumber'], undoLog),
      vendorOrder: makeRepo('vendorOrders', ['id', 'orderNumber'], undoLog),
      orderItem: makeRepo('orderItems', ['id'], undoLog),
      orderStatusHistory: makeRepo('orderStatusHistory', ['id'], undoLog),
      orderIdempotencyRecord: makeRepo(
        'orderIdempotencyRecords',
        ['id', ['buyerId', 'idempotencyKey']],
        undoLog,
      ),
      cart: makeRepo('carts', ['id', 'buyerId'], undoLog),
      cartItem: makeRepo('cartItems', ['id'], undoLog),
      payment: makeRepo('payments', ['id', 'parentOrderId'], undoLog),
      paymentAttempt: makeRepo('paymentAttempts', ['id'], undoLog),
      receivable: makeRepo('receivables', ['id', ['vendorOrderId', 'acceptanceRef']], undoLog),
      payable: makeRepo('payables', ['id'], undoLog),
      debtLedgerEntry: makeRepo('debtLedgerEntries', ['id', 'idempotencyKey'], undoLog),
      debtPayment: makeRepo('debtPayments', ['id', ['buyerId', 'idempotencyKey']], undoLog),
      debtPaymentAllocation: makeRepo('debtPaymentAllocations', ['id'], undoLog),
      debtHold: makeRepo('debtHolds', ['id', 'idempotencyKey'], undoLog),
      debtAdjustment: makeRepo('debtAdjustments', ['id', 'idempotencyKey'], undoLog),
      vendorRecovery: makeRepo('vendorRecoveries', ['id', 'sourceAdjustmentId'], undoLog),
      settlement: makeRepo('settlements', ['id'], undoLog),
      settlementItem: makeRepo('settlementItems', ['id'], undoLog),
      vendorPayout: makeRepo('vendorPayouts', ['id', 'idempotencyKey'], undoLog),
      payoutAllocation: makeRepo('payoutAllocations', ['id'], undoLog),
      vendorBankAccount: makeRepo('vendorBankAccounts', ['id'], undoLog),
      debtAgreement: makeRepo('debtAgreements', ['id', 'documentId'], undoLog),
      extensionRequest: makeRepo('extensionRequests', ['id'], undoLog),
      dueDateHistory: makeRepo('dueDateHistory', ['id'], undoLog),
      vendorAgreement: makeRepo('vendorAgreements', ['id'], undoLog),
      debtOutboxEvent: makeRepo('debtOutboxEvents', ['id'], undoLog),
      debtAuditEvent: makeRepo('debtAuditEvents', ['id'], undoLog),
    };
  }

  const rootClient = buildClient();
  const prisma: any = {
    ...rootClient,
    $transaction: vi.fn(async (cb: any) => {
      const heldLocks: string[] = [];
      const undoLog: Array<() => void> = [];
      const txClient = buildClient((key) => acquireLockKey(key, heldLocks), undoLog);
      try {
        return await cb(txClient);
      } catch (err) {
        for (let i = undoLog.length - 1; i >= 0; i--) {
          undoLog[i]!();
        }
        throw err;
      } finally {
        releaseAllTxLocks(heldLocks);
      }
    }),
  };

  return { prisma, store, nextId, uuid };
}

describe('Kaggri Trade Debt Module — Comprehensive QA Scenarios (TC01–TC38 & IT01–IT21)', () => {
  let prisma: any;
  let store: ReturnType<typeof createStatefulPrismaHarness>['store'];
  let nextId: () => string;

  let config: ConfigService;
  let reservationService: CreditReservationService;
  let creditService: CreditService;
  let quoteContract: any;
  let debtCheckout: DebtCheckoutService;
  let ledger: DebtLedgerService;
  let recognition: DebtRecognitionService;
  let collection: DebtCollectionService;
  let holdAdjustment: DebtHoldAdjustmentService;
  let settlementService: DebtSettlementService;
  let extensionReport: DebtExtensionReportService;
  let debtJobs: DebtJobsService;
  let lifecycleHooks: OrderPaymentLifecycleHooks;
  let inventoryReservation: any;
  let orderNumberGen: any;
  let ordersService: OrdersService;
  let vendorOrdersService: VendorOrdersService;
  let paymentContract: PaymentIntegrationContractService;
  let orderExpiry: OrderExpiryService;

  const BUYER_A = '11111111-1111-4111-8111-111111111111';
  const BUYER_B = '22222222-2222-4222-8222-222222222222';
  const ADMIN_ID = '33333333-3333-4333-8333-333333333333';
  const VENDOR_AN_USER = '44444444-4444-4444-8444-444444444441';
  const VENDOR_AN_ID = '55555555-5555-4555-8555-555555555551';
  const VENDOR_BINH_USER = '44444444-4444-4444-8444-444444444442';
  const VENDOR_BINH_ID = '55555555-5555-4555-8555-555555555552';

  function seedFixtureBudget(limitVnd = 100_000_000n) {
    store.creditBudgets.push({
      id: nextId(),
      singletonKey: 'GLOBAL',
      limitAmountVnd: limitVnd,
      enabled: true,
      version: 0,
      reason: 'Seed fixture',
      changedByUserId: ADMIN_ID,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  }

  function seedActiveBuyerAccount(opts: {
    buyerId?: string;
    vendorId?: string;
    limitVnd?: bigint;
    depositOnReceiptAllowed?: boolean;
    minReceiptDepositBps?: number;
    partialCreditAllowed?: boolean;
    minUpfrontBps?: number;
    fullCreditAllowed?: boolean;
    termDays?: number;
    overdueBlock?: boolean;
    graceMinutes?: number;
    status?: CreditAccountStatus;
    accepted?: boolean;
  } = {}) {
    const buyerId = opts.buyerId ?? BUYER_A;
    const accId = nextId();
    const polId = nextId();
    const limitVnd = opts.limitVnd ?? 50_000_000n;
    const acceptedAt = opts.accepted === false ? null : new Date('2026-11-01T00:00:00Z');

    store.users.push({
      id: buyerId,
      email: `${buyerId}@test.vn`,
      fullName: 'Buyer Test',
      role: UserRole.BUYER,
      accountStatus: AccountStatus.ACTIVE,
      buyerProfile: { id: nextId(), buyerType: BuyerType.BUSINESS },
    });

    store.creditPolicyVersions.push({
      id: polId,
      accountId: accId,
      versionNo: 1,
      creditLimitVnd: limitVnd,
      minUpfrontBps: opts.minUpfrontBps ?? 3000,
      depositOnReceiptAllowed: opts.depositOnReceiptAllowed ?? true,
      minReceiptDepositBps: opts.minReceiptDepositBps ?? 3000,
      partialCreditAllowed: opts.partialCreditAllowed ?? true,
      fullCreditAllowed: opts.fullCreditAllowed ?? true,
      termDays: opts.termDays ?? 30,
      dueAnchor: CreditDueAnchor.ACCEPTED_AT,
      effectiveFrom: new Date('2026-01-01T00:00:00Z'),
      effectiveTo: null,
      acceptedAt,
      acceptedByUserId: acceptedAt ? buyerId : null,
      approvedByUserId: ADMIN_ID,
      overdueBlock: opts.overdueBlock ?? true,
      graceMinutes: opts.graceMinutes ?? 0,
    });

    store.creditAccounts.push({
      id: accId,
      buyerId,
      vendorId: opts.vendorId ?? VENDOR_AN_ID,
      status: opts.status ?? CreditAccountStatus.ACTIVE,
      creditLimitVnd: limitVnd,
      activePolicyVersionId: opts.accepted === false ? null : polId,
      suspendedReason: null,
      version: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    return { accId, polId };
  }

  function makeStockQuote(opts: {
    id?: string;
    buyerId?: string;
    groups?: Array<{ vendorId: string; goodsVnd: number; shipVnd: number }>;
    checkoutType?: CheckoutType;
  } = {}) {
    const qId = opts.id ?? nextId();
    const buyerId = opts.buyerId ?? BUYER_A;
    const groups = opts.groups ?? [{ vendorId: VENDOR_AN_ID, goodsVnd: 10_000_000, shipVnd: 500_000 }];
    const merchandiseSubtotalVnd = groups.reduce((s, g) => s + g.goodsVnd, 0);
    const shippingFeeVnd = groups.reduce((s, g) => s + g.shipVnd, 0);
    const vendorGroups = groups.map((g, idx) => {
      const vgId = `vg-${qId}-${idx}`;
      const productId = `prod-${idx}`;
      const item = {
        id: `qi-${qId}-${idx}`,
        quoteId: qId,
        vendorGroupId: vgId,
        productId,
        vendorId: g.vendorId,
        publishedRevisionId: `rev-${idx}`,
        productNameSnapshot: `Nông sản ${idx + 1}`,
        saleUnitSnapshot: SaleUnit.KG,
        unitPriceVnd: g.goodsVnd,
        quantity: new Prisma.Decimal(1),
        minimumOrderQuantitySnapshot: new Prisma.Decimal(1),
        lineSubtotalVnd: g.goodsVnd,
        availabilityAtPreview: opts.checkoutType ?? CheckoutType.IN_STOCK,
      };
      return {
        id: vgId,
        quoteId: qId,
        vendorId: g.vendorId,
        vendorDisplayName: g.vendorId === VENDOR_AN_ID ? 'Vendor An' : 'Vendor Bình',
        merchandiseSubtotalVnd: g.goodsVnd,
        shippingFeeVnd: g.shipVnd,
        totalVnd: g.goodsVnd + g.shipVnd,
        items: [item],
      };
    });

    return {
      id: qId,
      buyerId,
      checkoutType: opts.checkoutType ?? CheckoutType.IN_STOCK,
      deliveryAddress: {
        recipientName: 'Nguyễn Văn A',
        recipientPhone: '0901234567',
        province: 'Đà Nẵng',
        ward: 'Hải Châu 1',
        addressLine: '123 Lê Duẩn',
      },
      merchandiseSubtotalVnd,
      shippingFeeVnd,
      totalVnd: merchandiseSubtotalVnd + shippingFeeVnd,
      expiresAt: new Date(Date.now() + 600_000),
      consumedAt: null,
      items: vendorGroups.flatMap((vg) => vg.items),
      vendorGroups,
    };
  }

  beforeEach(() => {
    lockQueues.clear();
    const harness = createStatefulPrismaHarness();
    prisma = harness.prisma;
    store = harness.store;
    nextId = harness.nextId;

    store.vendorProfiles.push(
      { id: VENDOR_AN_ID, userId: VENDOR_AN_USER, displayName: 'Vendor An' },
      { id: VENDOR_BINH_ID, userId: VENDOR_BINH_USER, displayName: 'Vendor Bình' },
    );
    store.vendorAgreements.push(
      { id: nextId(), vendorId: VENDOR_AN_ID, status: VendorAgreementStatus.SIGNED, agreementNumber: 'G1B-AN', template: { version: '1.0' } },
      { id: nextId(), vendorId: VENDOR_BINH_ID, status: VendorAgreementStatus.SIGNED, agreementNumber: 'G1B-BINH', template: { version: '1.0' } },
    );

    config = new ConfigService({
      DEFAULT_PLATFORM_CREDIT_BUDGET_VND: '100000000',
      DEFAULT_VENDOR_COMMISSION_BPS: '2000', // Fixture B: 80% basis (10M -> 8M)
      DEFAULT_VENDOR_PAYABLE_TERM_DAYS: '7',
      ORDER_PAYMENT_TTL_MINUTES: '15',
      ORDER_CONFIRMATION_TTL_HOURS: '24',
      DEBT_SWEEP_INTERVAL_SECONDS: '0',
    });

    reservationService = new CreditReservationService(prisma, config);
    creditService = new CreditService(prisma, reservationService);

    const quotesById = new Map<string, any>();
    quoteContract = {
      __register: (q: any) => quotesById.set(q.id, q),
      getQuoteById: vi.fn(async (id: string, buyerId: string) => {
        const q = quotesById.get(id);
        if (!q || q.buyerId !== buyerId) throw new Error('Quote not found');
        return q;
      }),
      validateQuoteForOrderCreation: vi.fn(async (id: string, buyerId: string) => {
        const q = quotesById.get(id);
        if (!q || q.buyerId !== buyerId) throw new Error('Quote not found');
        return q;
      }),
      markQuoteConsumed: vi.fn(async (id: string) => {
        const q = quotesById.get(id);
        if (q) q.consumedAt = new Date();
      }),
    };

    const policies = {
      resolveVendorOrderSalesPolicy: vi.fn(async () => ({
        supportedModes: Object.values(DebtPaymentMode),
        storePolicyVersionId: 'test-store',
        productPolicyRefs: [],
        policyFingerprint: 'test-store-version-1',
        effectiveReceiptMinBps: 3000,
        effectivePartialMinUpfrontBps: 1,
        effectivePartialMaxTermDays: 90,
        effectiveFullMaxTermDays: 90,
      })),
    } as unknown as SalesPaymentPolicyService;
    debtCheckout = new DebtCheckoutService(prisma, quoteContract, creditService, policies);
    paymentOptionsByQuote.clear();
    ledger = new DebtLedgerService();
    const lots = new DebtCollectionLotService(ledger, config);
    recognition = new DebtRecognitionService(ledger, lots);
    collection = new DebtCollectionService(prisma, ledger, lots);
    holdAdjustment = new DebtHoldAdjustmentService(prisma, ledger);
    settlementService = new DebtSettlementService(prisma, ledger);
    extensionReport = new DebtExtensionReportService(prisma, config);
    debtJobs = new DebtJobsService(prisma, config, ledger, reservationService);

    lifecycleHooks = new OrderPaymentLifecycleHooks();
    lifecycleHooks.onDeliveryAccepted(async (tx, event) => {
      await recognition.recognizeOnDeliveryAccepted(tx, {
        vendorOrderId: event.vendorOrderId,
        acceptanceRef: event.acceptanceRef,
        acceptedAt: event.acceptedAt,
        acceptedGoodsAmountVnd: BigInt(event.acceptedGoodsAmountVnd),
        actorUserId: event.actorUserId,
        actorType: event.actorType,
      });
    });
    lifecycleHooks.onDebtPayosSettled(async (event) => {
      await collection.resolveDebtPayment(
        event.debtPaymentId,
        event.outcome,
        SYSTEM_DEBT_ACTOR,
        event.reason,
      );
    });

    inventoryReservation = {
      reserveStock: vi.fn(async (tx: any, orderItemId: string) => {
        const item = store.orderItems.find((i) => i.id === orderItemId);
        if (item) {
          item._orderItemReservations = [{ id: nextId(), status: ReservationStatus.ACTIVE }];
        }
        return { id: nextId() };
      }),
      releaseReservationsForOrder: vi.fn().mockResolvedValue(1),
      consumeReservationsForVendorOrder: vi.fn().mockResolvedValue(1),
    };

    let orderSeq = 1;
    orderNumberGen = {
      generateParentOrderNumber: vi.fn(() => `PO-20261127-${String(orderSeq++).padStart(4, '0')}`),
      generateVendorOrderNumber: vi.fn((poNum: string, idx: number) => `${poNum}-V${idx + 1}`),
    };

    ordersService = new OrdersService(
      prisma,
      quoteContract,
      inventoryReservation,
      orderNumberGen,
      config,
      lifecycleHooks,
      debtCheckout,
      reservationService,
    );
    vendorOrdersService = new VendorOrdersService(
      prisma,
      inventoryReservation,
      reservationService,
      lifecycleHooks,
    );
    paymentContract = new PaymentIntegrationContractService(prisma, reservationService);
    orderExpiry = new OrderExpiryService(
      prisma,
      inventoryReservation,
      lifecycleHooks,
      reservationService,
    );
  });

  // =========================================================================
  // BLOCK 1: TC01–TC07, TC09 & IT01–IT04
  // =========================================================================

  function seedAcceptedVendorOrder(acceptedGoodsAmountVnd: bigint) {
    const id = nextId();
    store.vendorOrders.push({
      id,
      vendorId: VENDOR_AN_ID,
      status: VendorOrderStatus.COMPLETED,
      acceptedAt: new Date(),
      acceptedGoodsAmountVnd,
    });
    return id;
  }

  async function captureOrderPayment(orderId: string, reference: string, amount: number) {
    const result = await paymentContract.applyPaymentSucceeded(orderId, reference, amount);
    const paymentId = nextId();
    store.payments.push({ id: paymentId, parentOrderId: orderId, paidAt: new Date() });
    for (const order of store.vendorOrders.filter((candidate) => candidate.parentOrderId === orderId)) {
      store.paymentAllocations.push({
        id: nextId(), paymentId, vendorOrderId: order.id,
        merchandiseAmountVnd: order.requiredUpfrontGoodsVnd,
      });
    }
    return result;
  }

  const paymentOptionsByQuote = new Map<string, Awaited<ReturnType<DebtCheckoutService['getPaymentOptions']>>>();
  async function createDebtOrder(buyerId: string, key: string, dto: CreateOrderDto) {
    const mode = dto.paymentMode ?? DebtPaymentMode.FULL_PAYMENT;
    if (mode === DebtPaymentMode.FULL_PAYMENT) return ordersService.createOrder(buyerId, key, dto);
    const quote = await quoteContract.getQuoteById(dto.checkoutQuoteId, buyerId);
    const options = quote.consumedAt
      ? paymentOptionsByQuote.get(quote.id)!
      : await debtCheckout.getPaymentOptions(buyerId, quote.id);
    paymentOptionsByQuote.set(quote.id, options);
    return ordersService.createOrder(buyerId, key, {
      checkoutQuoteId: quote.id,
      vendorSelections: options.vendorGroups.map((group) => {
        const option = group.options.find((candidate) => candidate.mode === mode)!;
        const policyVersionId = dto.policyVersionId ?? option.policyVersionId;
        return {
          vendorGroupId: group.vendorGroupId,
          paymentMode: mode,
          upfrontBps: dto.upfrontBps ?? option.defaultUpfrontBps,
          ...(policyVersionId ? { policyVersionId } : {}),
          policyFingerprint: option.policyFingerprint,
        };
      }),
    });
  }

  it('TC01: Unapproved, PENDING_ACCEPTANCE, and SUSPENDED buyers are blocked from credit while FULL_PAYMENT works', async () => {
    seedFixtureBudget();

    // 1. No CreditAccount at all
    const q1 = makeStockQuote({ buyerId: BUYER_A });
    quoteContract.__register(q1);
    const optsUnapproved = await debtCheckout.getPaymentOptions(BUYER_A, q1.id);
    expect(optsUnapproved.vendorGroups[0]!.options.find((o) => o.mode === DebtPaymentMode.FULL_PAYMENT)?.eligible).toBe(true);
    expect(optsUnapproved.vendorGroups[0]!.options.find((o) => o.mode === DebtPaymentMode.DEPOSIT_ON_RECEIPT)?.blockedReasons).toContain('CREDIT_NOT_APPROVED');

    await expect(
      createDebtOrder(BUYER_A, 'idem-tc01-1', {
        checkoutQuoteId: q1.id,
        paymentMode: DebtPaymentMode.DEPOSIT_ON_RECEIPT,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.CREDIT_NOT_APPROVED });

    // 2. PENDING_ACCEPTANCE
    const { accId } = seedActiveBuyerAccount({
      buyerId: BUYER_A,
      status: CreditAccountStatus.PENDING_ACCEPTANCE,
      accepted: false,
    });
    await expect(
      createDebtOrder(BUYER_A, 'idem-tc01-2', {
        checkoutQuoteId: q1.id,
        paymentMode: DebtPaymentMode.FULL_CREDIT,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.POLICY_NOT_ACCEPTED });

    // 3. SUSPENDED
    await prisma.creditAccount.update({
      where: { id: accId },
      data: { status: CreditAccountStatus.SUSPENDED },
    });
    await expect(
      createDebtOrder(BUYER_A, 'idem-tc01-3', {
        checkoutQuoteId: q1.id,
        paymentMode: DebtPaymentMode.FULL_CREDIT,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.CREDIT_SUSPENDED });
  });

  it('TC02 & TC03 / IT02: Reserves within the vendor limit and ignores the legacy platform budget', async () => {
    // Budget remaining = 5M (limit 35M, existing AR 30M), Buyer A limit 50M (AR 30M -> free 20M)
    seedFixtureBudget(35_000_000n);
    const { polId, accId } = seedActiveBuyerAccount({ buyerId: BUYER_A, limitVnd: 50_000_000n });

    store.receivables.push({
      id: nextId(),
      buyerId: BUYER_A,
      vendorOrderId: nextId(),
      acceptanceRef: 'seed-ar',
      creditAccountId: store.creditPolicyVersions.find((policy) => policy.id === polId)!.accountId,
      creditorVendorId: VENDOR_AN_ID,
      policyVersionId: polId,
      paymentMode: DebtPaymentMode.PARTIAL_CREDIT,
      originalAmountVnd: 30_000_000n,
      outstandingAmountVnd: 30_000_000n,
      disputedAmountVnd: 0n,
      recognizedAt: new Date(),
      dueAt: new Date(Date.now() + 86400_000 * 10),
      originalDueAt: new Date(Date.now() + 86400_000 * 10),
      recordStatus: DebtRecordStatus.OPEN,
      version: 0,
    });

    const qBudget = makeStockQuote({
      buyerId: BUYER_A,
      groups: [{ vendorId: VENDOR_AN_ID, goodsVnd: 10_000_000, shipVnd: 500_000 }],
    });
    quoteContract.__register(qBudget);

    const qOverLimit = makeStockQuote({
      buyerId: BUYER_A,
      groups: [{ vendorId: VENDOR_AN_ID, goodsVnd: 25_000_000, shipVnd: 0 }],
    });
    quoteContract.__register(qOverLimit);

    await expect(
      createDebtOrder(BUYER_A, 'idem-tc03-limit', {
        checkoutQuoteId: qOverLimit.id,
        paymentMode: DebtPaymentMode.FULL_CREDIT,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.CREDIT_LIMIT_EXCEEDED });
    expect(store.creditReservations).toHaveLength(0);

    // Request 7M credit within both limits -> succeeds and reserves 7M
    const resOrder = await createDebtOrder(BUYER_A, 'idem-tc02-ok', {
      checkoutQuoteId: qBudget.id,
      paymentMode: DebtPaymentMode.DEPOSIT_ON_RECEIPT,
      upfrontBps: 3000,
    });
    expect(resOrder.creditAmountVnd).toBe(7_000_000);
    expect(resOrder.requiredUpfrontTotalVnd).toBe(3_500_000);
    expect(store.creditReservations).toHaveLength(1);
    expect(store.creditReservations[0].remainingAmountVnd).toBe(7_000_000n);
  });

  it('TC04 / IT01: Fixture A concurrent 2x15M credit checkouts serialize — exactly 1 succeeds, 1 throws 409 CREDIT_LIMIT_EXCEEDED', async () => {
    seedFixtureBudget(100_000_000n);
    const { accId, polId } = seedActiveBuyerAccount({ buyerId: BUYER_A, limitVnd: 50_000_000n });

    // Fixture A: AR 20M + existing reservation 10M -> available 20M
    store.receivables.push({
      id: nextId(),
      buyerId: BUYER_A,
      vendorOrderId: nextId(),
      acceptanceRef: 'fixA-ar',
      creditAccountId: store.creditPolicyVersions.find((policy) => policy.id === polId)!.accountId,
      creditorVendorId: VENDOR_AN_ID,
      policyVersionId: polId,
      paymentMode: DebtPaymentMode.PARTIAL_CREDIT,
      originalAmountVnd: 20_000_000n,
      outstandingAmountVnd: 20_000_000n,
      disputedAmountVnd: 0n,
      recognizedAt: new Date(),
      dueAt: new Date(Date.now() + 86400_000 * 15),
      originalDueAt: new Date(Date.now() + 86400_000 * 15),
      recordStatus: DebtRecordStatus.OPEN,
      version: 0,
    });
    store.creditReservations.push({
      id: nextId(),
      accountId: accId,
      vendorOrderId: nextId(),
      policyVersionId: polId,
      checkoutAttemptId: 'seed-res',
      reservedAmountVnd: 10_000_000n,
      remainingAmountVnd: 10_000_000n,
      status: CreditReservationStatus.COMMITTED,
      expiresAt: new Date(Date.now() + 600_000),
      sourceKey: 'seed-vo:seed-res',
    });

    const q1 = makeStockQuote({ buyerId: BUYER_A, groups: [{ vendorId: VENDOR_AN_ID, goodsVnd: 15_000_000, shipVnd: 0 }] });
    const q2 = makeStockQuote({ buyerId: BUYER_A, groups: [{ vendorId: VENDOR_AN_ID, goodsVnd: 15_000_000, shipVnd: 0 }] });
    quoteContract.__register(q1);
    quoteContract.__register(q2);

    const results = await Promise.allSettled([
      createDebtOrder(BUYER_A, 'idem-conc-1', {
        checkoutQuoteId: q1.id,
        paymentMode: DebtPaymentMode.FULL_CREDIT,
      }),
      createDebtOrder(BUYER_A, 'idem-conc-2', {
        checkoutQuoteId: q2.id,
        paymentMode: DebtPaymentMode.FULL_CREDIT,
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toMatchObject({ code: ErrorCode.CREDIT_LIMIT_EXCEEDED });

    const exposure = await reservationService.computeAccountExposure(prisma, accId, BUYER_A);
    expect(exposure.reservedAmountVnd).toBe(25_000_000); // 10M + 15M
    expect(exposure.totalExposureVnd).toBe(45_000_000); // <= 50M
  });

  it('TC05, TC06 & IT03, IT04: Idempotency replay/conflict, cancel/expiry release, DEPOSIT_ON_RECEIPT auth, and Payment UNKNOWN keeps reservation', async () => {
    seedFixtureBudget(100_000_000n);
    const { accId } = seedActiveBuyerAccount({ buyerId: BUYER_A, limitVnd: 50_000_000n });

    // IT03: Idempotency replay & conflict
    const q1 = makeStockQuote({ buyerId: BUYER_A, groups: [{ vendorId: VENDOR_AN_ID, goodsVnd: 10_000_000, shipVnd: 500_000 }] });
    quoteContract.__register(q1);
    const created1 = await createDebtOrder(BUYER_A, 'idem-it03', {
      checkoutQuoteId: q1.id,
      paymentMode: DebtPaymentMode.DEPOSIT_ON_RECEIPT,
      upfrontBps: 3000,
    });
    const replayed = await createDebtOrder(BUYER_A, 'idem-it03', {
      checkoutQuoteId: q1.id,
      paymentMode: DebtPaymentMode.DEPOSIT_ON_RECEIPT,
      upfrontBps: 3000,
    });
    expect(replayed.id).toBe(created1.id);
    expect(store.creditReservations).toHaveLength(1);

    await expect(
      createDebtOrder(BUYER_A, 'idem-it03', {
        checkoutQuoteId: q1.id,
        paymentMode: DebtPaymentMode.FULL_CREDIT,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_KEY_CONFLICT });

    // TC06 / IT04: While payment attempt is PENDING (simulating PSP UNKNOWN / awaiting callback),
    // neither CreditReservationService nor DebtJobsService expires the reservation!
    const payId = nextId();
    store.payments.push({
      id: payId,
      parentOrderId: created1.id,
      status: PaymentSummaryStatus.PENDING,
    });
    store.paymentAttempts.push({
      id: nextId(),
      paymentId: payId,
      status: PaymentAttemptStatus.PENDING,
    });
    store.creditReservations[0].expiresAt = new Date(Date.now() - 10_000); // past due

    expect(await reservationService.expireStaleReservations(new Date())).toBe(0);
    expect(await debtJobs.expireStaleReservations(new Date())).toBe(0);
    expect(store.creditReservations[0].status).toBe(CreditReservationStatus.RESERVED);
    expect(store.creditReservations[0].remainingAmountVnd).toBe(7_000_000n);

    // IT04: Verified deposit 3.5M -> FINANCIAL_AUTHORIZED & PARTIALLY_PAID (NOT SUCCEEDED), reservation -> COMMITTED
    const payInfo = await paymentContract.getPayableOrder(created1.id);
    expect(payInfo.totalVnd).toBe(3_500_000);
    const applied = await captureOrderPayment(created1.id, 'PAYOS-DEP-1', 3_500_000);
    expect(applied.status).toBe(ParentOrderStatus.FINANCIAL_AUTHORIZED);
    expect(applied.paymentStatus).toBe(PaymentStatus.PARTIALLY_PAID);
    expect(applied.paymentStatus).not.toBe(PaymentStatus.SUCCEEDED);
    expect(store.creditReservations[0].status).toBe(CreditReservationStatus.COMMITTED);

    // TC05: Cancel before payment & expiry timeout release reservation
    const q2 = makeStockQuote({ buyerId: BUYER_A, groups: [{ vendorId: VENDOR_AN_ID, goodsVnd: 8_000_000, shipVnd: 0 }] });
    quoteContract.__register(q2);
    const created2 = await createDebtOrder(BUYER_A, 'idem-cancel-2', {
      checkoutQuoteId: q2.id,
      paymentMode: DebtPaymentMode.DEPOSIT_ON_RECEIPT,
      upfrontBps: 3000,
    });
    await ordersService.cancelOrderByBuyer(BUYER_A, created2.id, { reason: 'Đổi ý' });
    const res2 = store.creditReservations.find((r) => r.vendorOrderId === created2.vendorOrders[0]!.id);
    expect(res2.status).toBe(CreditReservationStatus.RELEASED);
    expect(res2.remainingAmountVnd).toBe(0n);

    // Expiry timeout
    const q3 = makeStockQuote({ buyerId: BUYER_A, groups: [{ vendorId: VENDOR_AN_ID, goodsVnd: 5_000_000, shipVnd: 0 }] });
    quoteContract.__register(q3);
    const created3 = await createDebtOrder(BUYER_A, 'idem-expire-3', {
      checkoutQuoteId: q3.id,
      paymentMode: DebtPaymentMode.DEPOSIT_ON_RECEIPT,
      upfrontBps: 3000,
    });
    store.parentOrders.find((p) => p.id === created3.id).paymentExpiresAt = new Date(Date.now() - 1_000);
    expect(await orderExpiry.processExpiredPaymentOrders()).toBe(1);
    const res3 = store.creditReservations.find((r) => r.vendorOrderId === created3.vendorOrders[0]!.id);
    expect(res3.status).toBe(CreditReservationStatus.EXPIRED);
    expect(res3.remainingAmountVnd).toBe(0n);

    const exp = await reservationService.computeAccountExposure(prisma, accId, BUYER_A);
    expect(exp.reservedAmountVnd).toBe(7_000_000); // only created1 remains committed
  });

  it('TC07 & TC38: Multi-vendor proportional allocation sums exactly and accepts at different timestamps', async () => {
    seedFixtureBudget(100_000_000n);
    seedActiveBuyerAccount({ buyerId: BUYER_A, limitVnd: 50_000_000n });

    // Uneven amounts where 30% causes remainder rounding
    const alloc = allocateProportionalVnd(3_333_333, [
      { id: 'v1', maxAmountVnd: 3_333_333 },
      { id: 'v2', maxAmountVnd: 3_333_333 },
      { id: 'v3', maxAmountVnd: 3_333_334 },
    ]);
    const sum = Array.from(alloc.values()).reduce((a, b) => a + b, 0);
    expect(sum).toBe(3_333_333);

    seedActiveBuyerAccount({ buyerId: BUYER_A, vendorId: VENDOR_BINH_ID });

    // Multi-vendor order accepted at different times (TC38)
    const qMulti = makeStockQuote({
      buyerId: BUYER_A,
      groups: [
        { vendorId: VENDOR_AN_ID, goodsVnd: 6_000_000, shipVnd: 200_000 },
        { vendorId: VENDOR_BINH_ID, goodsVnd: 4_000_000, shipVnd: 300_000 },
      ],
    });
    quoteContract.__register(qMulti);

    const po = await createDebtOrder(BUYER_A, 'idem-multi-1', {
      checkoutQuoteId: qMulti.id,
      paymentMode: DebtPaymentMode.DEPOSIT_ON_RECEIPT,
      upfrontBps: 3000,
    });
    expect(po.requiredUpfrontGoodsVnd).toBe(3_000_000);
    expect(po.creditAmountVnd).toBe(7_000_000);
    expect(po.vendorOrders[0]!.requiredUpfrontGoodsVnd! + po.vendorOrders[1]!.requiredUpfrontGoodsVnd!).toBe(3_000_000);

    await captureOrderPayment(po.id, 'PAYOS-MULTI-1', po.requiredUpfrontTotalVnd!);

    const voAn = po.vendorOrders.find((v) => v.vendorId === VENDOR_AN_ID)!;
    const voBinh = po.vendorOrders.find((v) => v.vendorId === VENDOR_BINH_ID)!;

    await vendorOrdersService.readyToShip(VENDOR_AN_USER, voAn.id);
    await vendorOrdersService.shipOrder(VENDOR_AN_USER, voAn.id);
    await vendorOrdersService.markDelivered(VENDOR_AN_USER, voAn.id);
    await vendorOrdersService.acceptDelivery(BUYER_A, voAn.id, { acceptanceRef: 'ACC-AN-1' });

    // Delay acceptance of Vendor Binh to verify distinct dueAt
    await new Promise((r) => setTimeout(r, 15));
    await vendorOrdersService.readyToShip(VENDOR_BINH_USER, voBinh.id);
    await vendorOrdersService.shipOrder(VENDOR_BINH_USER, voBinh.id);
    await vendorOrdersService.markDelivered(VENDOR_BINH_USER, voBinh.id);
    await vendorOrdersService.acceptDelivery(BUYER_A, voBinh.id, { acceptanceRef: 'ACC-BINH-1' });

    const arAn = store.receivables.find((r) => r.vendorOrderId === voAn.id);
    const arBinh = store.receivables.find((r) => r.vendorOrderId === voBinh.id);
    expect(arAn).toBeDefined();
    expect(arBinh).toBeDefined();
    expect(arBinh.dueAt.getTime()).toBeGreaterThan(arAn.dueAt.getTime());
    expect(arAn.originalAmountVnd + arBinh.originalAmountVnd).toBe(7_000_000n);
  });

  // =========================================================================
  // BLOCK 2: TC08, TC09, TC17, TC30–TC37 & IT05–IT08
  // =========================================================================

  it('TC30–TC32, TC09 & IT05: Fixture B DEPOSIT_ON_RECEIPT full acceptance -> AR=7M dueAt=acceptedAt, AP=2.4M, collect 7M idempotently', async () => {
    seedFixtureBudget(100_000_000n);
    const { accId } = seedActiveBuyerAccount({ buyerId: BUYER_A, limitVnd: 50_000_000n });

    const q = makeStockQuote({
      buyerId: BUYER_A,
      groups: [{ vendorId: VENDOR_AN_ID, goodsVnd: 10_000_000, shipVnd: 500_000 }],
    });
    quoteContract.__register(q);

    const po = await createDebtOrder(BUYER_A, 'idem-fixB-full', {
      checkoutQuoteId: q.id,
      paymentMode: DebtPaymentMode.DEPOSIT_ON_RECEIPT,
      upfrontBps: 3000,
    });
    await captureOrderPayment(po.id, 'PAYOS-B1', 3_500_000);

    const vo = po.vendorOrders[0]!;
    await vendorOrdersService.readyToShip(VENDOR_AN_USER, vo.id);
    await vendorOrdersService.shipOrder(VENDOR_AN_USER, vo.id);
    await vendorOrdersService.markDelivered(VENDOR_AN_USER, vo.id);
    const acceptedVo = await vendorOrdersService.acceptDelivery(BUYER_A, vo.id, {
      acceptanceRef: 'ACC-FIXB-1',
    });

    // Duplicate delivery acceptance with same ref is idempotent (TC09)
    const acceptedAgain = await vendorOrdersService.acceptDelivery(BUYER_A, vo.id, {
      acceptanceRef: 'ACC-FIXB-1',
    });
    expect(acceptedAgain.status).toBe(VendorOrderStatus.COMPLETED);
    expect(store.receivables).toHaveLength(1);
    expect(store.payables).toHaveLength(1);

    const ar = store.receivables[0];
    const ap = store.payables[0];
    expect(ar.originalAmountVnd).toBe(7_000_000n);
    expect(ar.dueAt.toISOString()).toBe(acceptedVo.acceptedAt);
    expect(ap.originalAmountVnd).toBe(2_400_000n); // Only the deposit is eligible
    expect(store.creditReservations[0].status).toBe(CreditReservationStatus.CONSUMED);
    expect(store.creditReservations[0].remainingAmountVnd).toBe(0n);

    // Collect remaining 7M receipt balance
    const dp = await collection.createDebtPayment(BUYER_A, 'pay-rec-bal-1', {
      vendorId: VENDOR_AN_ID,
      purpose: DebtPaymentPurpose.RECEIPT_BALANCE,
      strategy: DebtCollectionStrategy.SELECTED,
      amountVnd: 7_000_000,
      receivableIds: [ar.id],
    });
    await collection.resolveDebtPayment(dp.id, 'SUCCEEDED', SYSTEM_DEBT_ACTOR);
    // Duplicate callback -> idempotent, only 1 AR_PAYMENT_APPLIED entry
    await collection.resolveDebtPayment(dp.id, 'SUCCEEDED', SYSTEM_DEBT_ACTOR);

    const arEntries = store.debtLedgerEntries.filter(
      (e) => e.receivableId === ar.id && e.entryType === DebtLedgerEntryType.AR_PAYMENT_APPLIED,
    );
    expect(arEntries).toHaveLength(1);
    expect(store.receivables[0].outstandingAmountVnd).toBe(0n);
    expect(store.receivables[0].recordStatus).toBe(DebtRecordStatus.CLOSED);

    const exp = await reservationService.computeAccountExposure(prisma, accId, BUYER_A);
    expect(exp.totalExposureVnd).toBe(0);
    const accSummary = await creditService.getBuyerCreditAccount(BUYER_A, VENDOR_AN_ID);
    expect(accSummary.availableCreditVnd).toBe(50_000_000);
  });

  it('TC08, TC33 / IT06: Partial acceptance 9M out of 10M (3M deposit) -> AR=6M, AP=2.4M, available=44M, cannot collect old 7M', async () => {
    seedFixtureBudget(100_000_000n);
    seedActiveBuyerAccount({ buyerId: BUYER_A, limitVnd: 50_000_000n });

    const q = makeStockQuote({
      buyerId: BUYER_A,
      groups: [{ vendorId: VENDOR_AN_ID, goodsVnd: 10_000_000, shipVnd: 500_000 }],
    });
    quoteContract.__register(q);

    const po = await createDebtOrder(BUYER_A, 'idem-fixB-part', {
      checkoutQuoteId: q.id,
      paymentMode: DebtPaymentMode.DEPOSIT_ON_RECEIPT,
      upfrontBps: 3000,
    });
    await captureOrderPayment(po.id, 'PAYOS-B2', 3_500_000);

    const vo = po.vendorOrders[0]!;
    await vendorOrdersService.readyToShip(VENDOR_AN_USER, vo.id);
    await vendorOrdersService.shipOrder(VENDOR_AN_USER, vo.id);
    await vendorOrdersService.markDelivered(VENDOR_AN_USER, vo.id);
    await vendorOrdersService.acceptDelivery(BUYER_A, vo.id, {
      acceptanceRef: 'ACC-PART-9M',
      acceptedGoodsAmountVnd: 9_000_000,
    });

    const ar = store.receivables[0];
    const ap = store.payables[0];
    expect(ar.originalAmountVnd).toBe(6_000_000n);
    expect(ap.originalAmountVnd).toBe(2_400_000n);

    const acc = await creditService.getBuyerCreditAccount(BUYER_A, VENDOR_AN_ID);
    expect(acc.availableCreditVnd).toBe(44_000_000);

    // Cannot collect old 7M
    await expect(
      collection.createDebtPayment(BUYER_A, 'pay-old-7m', {
        vendorId: VENDOR_AN_ID,
        purpose: DebtPaymentPurpose.RECEIPT_BALANCE,
        strategy: DebtCollectionStrategy.SELECTED,
        amountVnd: 7_000_000,
        receivableIds: [ar.id],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_COLLECTABLE });
  });

  it('TC34 / IT07: Overpaid deposit (accepted 2M after 3M deposit) -> AR=0 (no negative AR), refundDue=1M outbox + audit', async () => {
    seedFixtureBudget(100_000_000n);
    seedActiveBuyerAccount({ buyerId: BUYER_A, limitVnd: 50_000_000n });

    const q = makeStockQuote({
      buyerId: BUYER_A,
      groups: [{ vendorId: VENDOR_AN_ID, goodsVnd: 10_000_000, shipVnd: 500_000 }],
    });
    quoteContract.__register(q);

    const po = await createDebtOrder(BUYER_A, 'idem-fixB-over', {
      checkoutQuoteId: q.id,
      paymentMode: DebtPaymentMode.DEPOSIT_ON_RECEIPT,
      upfrontBps: 3000,
    });
    await captureOrderPayment(po.id, 'PAYOS-B3', 3_500_000);

    const vo = po.vendorOrders[0]!;
    await vendorOrdersService.readyToShip(VENDOR_AN_USER, vo.id);
    await vendorOrdersService.shipOrder(VENDOR_AN_USER, vo.id);
    await vendorOrdersService.markDelivered(VENDOR_AN_USER, vo.id);
    await vendorOrdersService.acceptDelivery(BUYER_A, vo.id, {
      acceptanceRef: 'ACC-OVER-2M',
      acceptedGoodsAmountVnd: 2_000_000,
    });

    expect(store.receivables).toHaveLength(0); // AR = 0, never negative
    expect(store.creditReservations[0].status).toBe(CreditReservationStatus.RELEASED);
    expect(store.creditReservations[0].remainingAmountVnd).toBe(0n);

    const refundOutbox = store.debtOutboxEvents.find((e) => e.eventType === 'OverpaidRefundRequired');
    expect(refundOutbox).toBeDefined();
    expect(refundOutbox.payload.refundDueVnd).toBe('1000000');

    const refundAudit = store.debtAuditEvents.find((a) => a.action === 'OVERPAID_UPFRONT_REFUND_REQUIRED');
    expect(refundAudit).toBeDefined();
  });

  it('TC17, TC35, TC37 / IT08: PARTIAL_CREDIT AP paid independently on day 7 while AR due day 30 remains unpaid; cancel before acceptance releases limit', async () => {
    seedFixtureBudget(100_000_000n);
    seedActiveBuyerAccount({ buyerId: BUYER_A, limitVnd: 50_000_000n, termDays: 30 });

    const q = makeStockQuote({
      buyerId: BUYER_A,
      groups: [{ vendorId: VENDOR_AN_ID, goodsVnd: 10_000_000, shipVnd: 500_000 }],
    });
    quoteContract.__register(q);

    const po = await createDebtOrder(BUYER_A, 'idem-pc-1', {
      checkoutQuoteId: q.id,
      paymentMode: DebtPaymentMode.PARTIAL_CREDIT,
      upfrontBps: 3000,
    });
    await captureOrderPayment(po.id, 'PAYOS-PC1', 3_500_000);

    const vo = po.vendorOrders[0]!;
    await vendorOrdersService.readyToShip(VENDOR_AN_USER, vo.id);
    await vendorOrdersService.shipOrder(VENDOR_AN_USER, vo.id);
    await vendorOrdersService.markDelivered(VENDOR_AN_USER, vo.id);
    await vendorOrdersService.acceptDelivery(BUYER_A, vo.id, { acceptanceRef: 'ACC-PC-1' });

    const ar = store.receivables[0];
    const ap = store.payables[0];
    expect(ar.outstandingAmountVnd).toBe(7_000_000n);
    expect(ap.outstandingAmountVnd).toBe(2_400_000n);

    // Vendor adds bank account & Admin settles + pays AP 8M independently even though AR is still unpaid
    await settlementService.createVendorBankAccount(VENDOR_AN_USER, {
      bankName: 'Vietcombank',
      accountHolder: 'VENDOR AN',
      accountNumber: '0123456789',
    });
    const set = await settlementService.createSettlement(ADMIN_ID, {
      vendorId: VENDOR_AN_ID,
      periodStart: '2026-11-01',
      periodEnd: '2026-12-31',
    });
    const calc = await settlementService.calculateSettlement(ADMIN_ID, set.id, set.revision);
    const fin = await settlementService.finalizeSettlement(ADMIN_ID, set.id, calc.revision);
    const payout = await settlementService.initiatePayout(ADMIN_ID, set.id, 'payout-pc-1', {
      revision: fin.revision,
    });
    await settlementService.reconcileOrResolvePayout(
      ADMIN_ID,
      payout.id,
      'SUCCEEDED',
      'Paid day 7',
    );

    expect(store.payables[0].outstandingAmountVnd).toBe(0n);
    expect(store.receivables[0].outstandingAmountVnd).toBe(7_000_000n); // AR still unpaid!

    // TC37: Admin cancel on another DEPOSIT_ON_RECEIPT order before acceptance releases credit reservation
    const qCancel = makeStockQuote({
      buyerId: BUYER_A,
      groups: [{ vendorId: VENDOR_AN_ID, goodsVnd: 10_000_000, shipVnd: 500_000 }],
    });
    quoteContract.__register(qCancel);
    const poCancel = await createDebtOrder(BUYER_A, 'idem-tc37', {
      checkoutQuoteId: qCancel.id,
      paymentMode: DebtPaymentMode.DEPOSIT_ON_RECEIPT,
      upfrontBps: 3000,
    });
    await captureOrderPayment(poCancel.id, 'PAYOS-TC37', 3_500_000);
    await ordersService.cancelOrderByAdmin(ADMIN_ID, poCancel.id, 'Hủy trước nghiệm thu');
    const resCancel = store.creditReservations.find((r) => r.vendorOrderId === poCancel.vendorOrders[0]!.id);
    expect(resCancel.status).toBe(CreditReservationStatus.RELEASED);
    expect(resCancel.remainingAmountVnd).toBe(0n);
  });

  // =========================================================================
  // BLOCK 3: TC10–TC16 & IT09–IT11
  // =========================================================================

  it('TC10–TC16 / IT09–IT11: Partial payment, multi-AR AUTO 8/12/10M->15M, failed payment, overdue block & reactivation, concurrent collection, extension', async () => {
    seedFixtureBudget(100_000_000n);
    const { polId, accId } = seedActiveBuyerAccount({ buyerId: BUYER_A, limitVnd: 50_000_000n, overdueBlock: true, graceMinutes: 0 });

    // IT09: Create overdue AR 7M
    const arOverdueId = nextId();
    store.receivables.push({
      id: arOverdueId,
      buyerId: BUYER_A,
      vendorOrderId: seedAcceptedVendorOrder(7_000_000n),
      acceptanceRef: 'ar-od-1',
      creditAccountId: store.creditPolicyVersions.find((policy) => policy.id === polId)!.accountId,
      creditorVendorId: VENDOR_AN_ID,
      policyVersionId: polId,
      paymentMode: DebtPaymentMode.PARTIAL_CREDIT,
      originalAmountVnd: 7_000_000n,
      outstandingAmountVnd: 7_000_000n,
      disputedAmountVnd: 0n,
      recognizedAt: new Date('2026-10-01T00:00:00Z'),
      dueAt: new Date(Date.now() - 86400_000), // overdue
      originalDueAt: new Date(Date.now() - 86400_000),
      recordStatus: DebtRecordStatus.OPEN,
      version: 0,
    });
    store.debtLedgerEntries.push({
      id: nextId(),
      debtType: DebtType.AR,
      receivableId: arOverdueId,
      entryType: DebtLedgerEntryType.AR_RECOGNIZED,
      signedAmountVnd: 7_000_000n,
      idempotencyKey: `ar_rec:${arOverdueId}`,
      effectiveAt: new Date('2026-10-01T00:00:00Z'),
    });

    // TC15: Overdue blocks new credit checkout
    const qBlocked = makeStockQuote({ buyerId: BUYER_A, groups: [{ vendorId: VENDOR_AN_ID, goodsVnd: 2_000_000, shipVnd: 0 }] });
    quoteContract.__register(qBlocked);
    await expect(
      createDebtOrder(BUYER_A, 'idem-od-block', {
        checkoutQuoteId: qBlocked.id,
        paymentMode: DebtPaymentMode.FULL_CREDIT,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.OVERDUE_DEBT });

    // TC13: Failed payment leaves AR untouched at 7M
    const dpFail = await collection.createDebtPayment(BUYER_A, 'dp-fail-1', {
      vendorId: VENDOR_AN_ID,
      purpose: DebtPaymentPurpose.DEBT_COLLECTION,
      strategy: DebtCollectionStrategy.SELECTED,
      amountVnd: 4_000_000,
      receivableIds: [arOverdueId],
    });
    await collection.resolveDebtPayment(dpFail.id, 'FAILED', SYSTEM_DEBT_ACTOR, 'Card declined');
    expect(store.receivables.find((r) => r.id === arOverdueId).outstandingAmountVnd).toBe(7_000_000n);

    // TC10 / IT09: Pay 4M -> AR=3M (still overdue & blocked)
    const dp4 = await collection.createDebtPayment(BUYER_A, 'dp-part-4m', {
      vendorId: VENDOR_AN_ID,
      purpose: DebtPaymentPurpose.DEBT_COLLECTION,
      strategy: DebtCollectionStrategy.SELECTED,
      amountVnd: 4_000_000,
      receivableIds: [arOverdueId],
    });
    await collection.resolveDebtPayment(dp4.id, 'SUCCEEDED', SYSTEM_DEBT_ACTOR);
    expect(store.receivables.find((r) => r.id === arOverdueId).outstandingAmountVnd).toBe(3_000_000n);
    expect((await creditService.getBuyerCreditAccount(BUYER_A, VENDOR_AN_ID)).blockedReasons).toContain('OVERDUE_DEBT');

    // IT11: Two concurrent collections for remaining 3M -> only 1 succeeds, 1 throws 409 INSUFFICIENT_COLLECTABLE
    const concPay = await Promise.allSettled([
      collection.createDebtPayment(BUYER_A, 'dp-conc-3m-1', {
        vendorId: VENDOR_AN_ID,
        purpose: DebtPaymentPurpose.DEBT_COLLECTION,
        strategy: DebtCollectionStrategy.SELECTED,
        amountVnd: 3_000_000,
        receivableIds: [arOverdueId],
      }),
      collection.createDebtPayment(BUYER_A, 'dp-conc-3m-2', {
        vendorId: VENDOR_AN_ID,
        purpose: DebtPaymentPurpose.DEBT_COLLECTION,
        strategy: DebtCollectionStrategy.SELECTED,
        amountVnd: 3_000_000,
        receivableIds: [arOverdueId],
      }),
    ]);
    const concOk = concPay.filter((r): r is PromiseFulfilledResult<any> => r.status === 'fulfilled');
    const concErr = concPay.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(concOk).toHaveLength(1);
    expect(concErr).toHaveLength(1);
    expect(concErr[0]!.reason).toMatchObject({ code: ErrorCode.INSUFFICIENT_COLLECTABLE });

    // TC14 / IT09: Resolve the winning 3M payment -> AR=0, CLOSED, OVERDUE_DEBT cleared, account reactivated for checkout
    await collection.resolveDebtPayment(concOk[0]!.value.id, 'SUCCEEDED', SYSTEM_DEBT_ACTOR);
    expect(store.receivables.find((r) => r.id === arOverdueId).outstandingAmountVnd).toBe(0n);
    expect(store.receivables.find((r) => r.id === arOverdueId).recordStatus).toBe(DebtRecordStatus.CLOSED);
    const reactivatedAcc = await creditService.getBuyerCreditAccount(BUYER_A, VENDOR_AN_ID);
    expect(reactivatedAcc.blockedReasons).toEqual([]);
    expect(reactivatedAcc.allowedActions).toContain('CHECKOUT');

    // TC11 / IT10: Multi-AR AUTO allocation: 8M, 12M, 10M -> pay 15M -> 8M / 7M / 0
    const mkAr = (amt: bigint, dayOffset: number) => {
      const id = nextId();
      const due = new Date(Date.now() + dayOffset * 86400_000);
      store.receivables.push({
        id,
        buyerId: BUYER_A,
        vendorOrderId: seedAcceptedVendorOrder(amt),
        acceptanceRef: `auto-${id}`,
        creditorVendorId: VENDOR_AN_ID,
        creditAccountId: accId,
        policyVersionId: polId,
        paymentMode: DebtPaymentMode.FULL_CREDIT,
        originalAmountVnd: amt,
        outstandingAmountVnd: amt,
        disputedAmountVnd: 0n,
        recognizedAt: new Date(),
        dueAt: due,
        originalDueAt: due,
        recordStatus: DebtRecordStatus.OPEN,
        version: 0,
      });
      store.debtLedgerEntries.push({
        id: nextId(),
        debtType: DebtType.AR,
        receivableId: id,
        entryType: DebtLedgerEntryType.AR_RECOGNIZED,
        signedAmountVnd: amt,
        idempotencyKey: `ar_rec:${id}`,
        effectiveAt: new Date(),
      });
      return id;
    };
    const ar8 = mkAr(8_000_000n, 5);
    const ar12 = mkAr(12_000_000n, 10);
    const ar10 = mkAr(10_000_000n, 15);

    const dpAuto = await collection.createDebtPayment(BUYER_A, 'dp-auto-15m', {
      vendorId: VENDOR_AN_ID,
      purpose: DebtPaymentPurpose.DEBT_COLLECTION,
      strategy: DebtCollectionStrategy.AUTO,
      amountVnd: 15_000_000,
    });
    expect(dpAuto.allocations).toHaveLength(2);
    expect(dpAuto.allocations.find((a: any) => a.receivableId === ar8)?.amountVnd).toBe(8_000_000n);
    expect(dpAuto.allocations.find((a: any) => a.receivableId === ar12)?.amountVnd).toBe(7_000_000n);

    await collection.resolveDebtPayment(dpAuto.id, 'SUCCEEDED', SYSTEM_DEBT_ACTOR);
    expect(store.receivables.find((r) => r.id === ar8).outstandingAmountVnd).toBe(0n);
    expect(store.receivables.find((r) => r.id === ar12).outstandingAmountVnd).toBe(5_000_000n);
    expect(store.receivables.find((r) => r.id === ar10).outstandingAmountVnd).toBe(10_000_000n);

    // TC16: Extension request updates dueAt and writes DueDateHistory
    const ar12Obj = store.receivables.find((r) => r.id === ar12);
    const oldDue = ar12Obj.dueAt;
    const newDue = new Date(oldDue.getTime() + 10 * 86400_000);
    const extReq = await extensionReport.requestExtension(BUYER_A, ar12, {
      requestedDueAt: newDue.toISOString(),
      reason: 'Chờ nghiệm thu dự án đối tác',
      version: ar12Obj.version,
    });
    const approvedExt = await extensionReport.reviewExtension(VENDOR_AN_USER, extReq.id, true, {
      version: extReq.version,
      reason: 'Đồng ý gia hạn 10 ngày',
    });
    expect(approvedExt.status).toBe(ExtensionRequestStatus.APPROVED);
    expect(store.receivables.find((r) => r.id === ar12).dueAt.getTime()).toBe(newDue.getTime());
    expect(store.receivables.find((r) => r.id === ar12).originalDueAt.getTime()).toBe(oldDue.getTime());
    expect(store.dueDateHistory).toHaveLength(1);
    expect(store.dueDateHistory[0].oldDueAt.getTime()).toBe(oldDue.getTime());
    expect(store.dueDateHistory[0].newDueAt.getTime()).toBe(newDue.getTime());
  });

  // =========================================================================
  // BLOCK 4: TC18–TC24, TC29 & IT12–IT17
  // =========================================================================

  it('TC19, TC21 / IT12: BR-DEBT-011 AR reduction before refund & decision idempotency', async () => {
    const arId = nextId();
    store.receivables.push({
      id: arId,
      buyerId: BUYER_A,
      vendorOrderId: nextId(),
      acceptanceRef: 'ar-adj-1',
      policyVersionId: nextId(),
      paymentMode: DebtPaymentMode.PARTIAL_CREDIT,
      originalAmountVnd: 7_000_000n,
      outstandingAmountVnd: 7_000_000n,
      disputedAmountVnd: 0n,
      recognizedAt: new Date(),
      dueAt: new Date(Date.now() + 86400_000 * 10),
      originalDueAt: new Date(Date.now() + 86400_000 * 10),
      recordStatus: DebtRecordStatus.OPEN,
      version: 0,
    });
    store.debtLedgerEntries.push({
      id: nextId(),
      debtType: DebtType.AR,
      receivableId: arId,
      entryType: DebtLedgerEntryType.AR_RECOGNIZED,
      signedAmountVnd: 7_000_000n,
      idempotencyKey: `ar_rec:${arId}`,
      effectiveAt: new Date(),
    });

    // Reduce 2M from 7M -> AR=5M, refund=0
    const r1 = await holdAdjustment.applyAdjustment(ADMIN_ID, {
      obligationType: DebtType.AR,
      obligationId: arId,
      decisionRef: 'DEC-IT12-A',
      reasonCode: DebtAdjustmentReasonCode.DISPUTE_GOODS_REDUCTION,
      responsibility: DebtResponsibility.VENDOR,
      signedAmountVnd: -2_000_000,
      reason: 'Giảm giá trị 2 triệu',
      version: 0,
    });
    expect(r1.arReductionVnd).toBe(2_000_000n);
    expect(r1.refundDueVnd).toBe(0n);
    expect(store.receivables[0].outstandingAmountVnd).toBe(5_000_000n);

    // Duplicate decisionRef (TC21 / IT12) -> idempotent, no extra subtraction
    const r1Dup = await holdAdjustment.applyAdjustment(ADMIN_ID, {
      obligationType: DebtType.AR,
      obligationId: arId,
      decisionRef: 'DEC-IT12-A',
      reasonCode: DebtAdjustmentReasonCode.DISPUTE_GOODS_REDUCTION,
      responsibility: DebtResponsibility.VENDOR,
      signedAmountVnd: -2_000_000,
      reason: 'Giảm giá trị 2 triệu',
      version: 1,
    });
    expect(r1Dup.idempotent).toBe(true);
    expect(store.receivables[0].outstandingAmountVnd).toBe(5_000_000n);

    // Simulate collected down to 1M, then reduce 2M -> AR=0, refund=1M
    store.receivables[0].outstandingAmountVnd = 1_000_000n;
    store.debtLedgerEntries.push({
      id: nextId(),
      debtType: DebtType.AR,
      receivableId: arId,
      entryType: DebtLedgerEntryType.AR_PAYMENT_APPLIED,
      signedAmountVnd: -4_000_000n,
      idempotencyKey: `ar_pay:${arId}:4m`,
      effectiveAt: new Date(),
    });

    const r2 = await holdAdjustment.applyAdjustment(ADMIN_ID, {
      obligationType: DebtType.AR,
      obligationId: arId,
      decisionRef: 'DEC-IT12-B',
      reasonCode: DebtAdjustmentReasonCode.DISPUTE_GOODS_REDUCTION,
      responsibility: DebtResponsibility.VENDOR,
      signedAmountVnd: -2_000_000,
      reason: 'Giảm tiếp 2 triệu khi AR còn 1 triệu',
      version: store.receivables[0].version,
    });
    expect(r2.arReductionVnd).toBe(1_000_000n);
    expect(r2.refundDueVnd).toBe(1_000_000n);
    expect(store.receivables[0].outstandingAmountVnd).toBe(0n);
    expect(store.receivables[0].recordStatus).toBe(DebtRecordStatus.CLOSED);
    expect(store.debtOutboxEvents.some((e) => e.eventType === 'OverpaidRefundRequired')).toBe(true);
  });

  it('TC18, TC20, TC22, TC24 / IT13, IT14: Multi-vendor hold (An 600k / Binh 200k), fault 67.5k vs Carrier fault, and post-payout VendorRecovery', async () => {
    const mkPayable = (vendorId: string, amt: bigint) => {
      const id = nextId();
      store.payables.push({
        id,
        vendorId,
        vendorOrderId: nextId(),
        acceptanceRef: `ap-${id}`,
        contractVersionId: 'G1B-V1',
        basisType: 'SUPPLY_PRICE',
        basisAmountVnd: amt,
        originalAmountVnd: amt,
        outstandingAmountVnd: amt,
        pendingAmountVnd: 0n,
        heldAmountVnd: 0n,
        availableAmountVnd: amt,
        finalizedUnpaidAmountVnd: 0n,
        recognizedAt: new Date(),
        eligibleAt: new Date(),
        dueAt: new Date(Date.now() + 7 * 86400_000),
        version: 0,
      });
      store.debtLedgerEntries.push({
        id: nextId(),
        debtType: DebtType.AP,
        payableId: id,
        entryType: DebtLedgerEntryType.AP_RECOGNIZED,
        signedAmountVnd: amt,
        toBucket: DebtBucket.AVAILABLE,
        movementAmountVnd: amt,
        idempotencyKey: `ap_rec:${id}`,
        effectiveAt: new Date(),
      });
      return id;
    };

    const apAnId = mkPayable(VENDOR_AN_ID, 600_000n);
    const apBinhId = mkPayable(VENDOR_BINH_ID, 200_000n);

    // Hold 90k on Vendor An -> An outstanding stays 600k (available 510k, held 90k), Binh untouched
    const holdAn = await holdAdjustment.createHold(ADMIN_ID, {
      payableId: apAnId,
      disputeId: 'DISP-AN-1',
      heldAmountVnd: 90_000,
      reason: 'Khiếu nại chất lượng Vendor An',
    });
    expect(store.payables.find((p) => p.id === apAnId).outstandingAmountVnd).toBe(600_000n);
    expect(store.payables.find((p) => p.id === apAnId).heldAmountVnd).toBe(90_000n);
    expect(store.payables.find((p) => p.id === apAnId).availableAmountVnd).toBe(510_000n);
    expect(store.payables.find((p) => p.id === apBinhId).availableAmountVnd).toBe(200_000n);
    expect(store.payables.find((p) => p.id === apBinhId).heldAmountVnd).toBe(0n);

    // IT13: Vendor An fault 67,500 -> AP reduced by 67,500 (532,500), remaining 22,500 released to available
    if (!('id' in holdAn)) throw new Error('Expected a payable hold');
    const adjAn = await holdAdjustment.applyAdjustment(ADMIN_ID, {
      obligationType: DebtType.AP,
      obligationId: apAnId,
      decisionRef: 'DEC-AN-67500',
      reasonCode: DebtAdjustmentReasonCode.VENDOR_FAULT,
      responsibility: DebtResponsibility.VENDOR,
      signedAmountVnd: -67_500,
      reason: 'Vendor An chịu lỗi 67.500đ',
      version: store.payables.find((p) => p.id === apAnId).version,
      holdId: holdAn.id,
    });
    expect(adjAn.apReductionVnd).toBe(67_500n);
    expect(store.payables.find((p) => p.id === apAnId).outstandingAmountVnd).toBe(532_500n);
    expect(store.payables.find((p) => p.id === apAnId).heldAmountVnd).toBe(0n);
    expect(store.payables.find((p) => p.id === apAnId).availableAmountVnd).toBe(532_500n);

    // TC20 / IT13: Carrier fault on another hold -> AP unchanged, hold released
    const holdCarrier = await holdAdjustment.createHold(ADMIN_ID, {
      payableId: apAnId,
      disputeId: 'DISP-CARRIER-1',
      heldAmountVnd: 100_000,
      reason: 'Kiểm tra hư hỏng vận chuyển',
    });
    if (!('id' in holdCarrier)) throw new Error('Expected a payable hold');
    const adjCarrier = await holdAdjustment.applyAdjustment(ADMIN_ID, {
      obligationType: DebtType.AP,
      obligationId: apAnId,
      decisionRef: 'DEC-CARRIER-1',
      reasonCode: DebtAdjustmentReasonCode.CARRIER_FAULT,
      responsibility: DebtResponsibility.CARRIER,
      signedAmountVnd: -100_000,
      reason: 'Lỗi thuộc Carrier, không trừ Vendor',
      version: store.payables.find((p) => p.id === apAnId).version,
      holdId: holdCarrier.id,
    });
    expect(adjCarrier.apReductionVnd).toBe(0n);
    expect(store.payables.find((p) => p.id === apAnId).outstandingAmountVnd).toBe(532_500n);
    expect(store.payables.find((p) => p.id === apAnId).heldAmountVnd).toBe(0n);

    // TC22, TC24 / IT14: Finalize & payout Vendor An 532,500, then post-payout adjustment -150,000 -> VendorRecovery OPEN, AP=0, old snapshot intact
    await settlementService.createVendorBankAccount(VENDOR_AN_USER, {
      bankName: 'ACB',
      accountHolder: 'VENDOR AN',
      accountNumber: '9988776655',
    });
    const set = await settlementService.createSettlement(ADMIN_ID, {
      vendorId: VENDOR_AN_ID,
      periodStart: '2026-11-01',
      periodEnd: '2026-12-31',
    });
    const calc = await settlementService.calculateSettlement(ADMIN_ID, set.id, set.revision);
    const fin = await settlementService.finalizeSettlement(ADMIN_ID, set.id, calc.revision);
    const origHash = fin.snapshotHash;
    const payout = await settlementService.initiatePayout(ADMIN_ID, set.id, 'payout-an-1', {
      revision: fin.revision,
    });
    await settlementService.reconcileOrResolvePayout(ADMIN_ID, payout.id, 'SUCCEEDED', 'Paid');

    const postAdj = await holdAdjustment.applyAdjustment(ADMIN_ID, {
      obligationType: DebtType.AP,
      obligationId: apAnId,
      decisionRef: 'DEC-POST-PAYOUT-1',
      reasonCode: DebtAdjustmentReasonCode.QUALITY_DEFECT,
      responsibility: DebtResponsibility.VENDOR,
      signedAmountVnd: -150_000,
      reason: 'Khiếu nại sau khi đã payout',
      version: store.payables.find((p) => p.id === apAnId).version,
    });
    expect(postAdj.apReductionVnd).toBe(0n);
    expect(postAdj.recovery?.status).toBe(VendorRecoveryStatus.OPEN);
    expect(postAdj.recovery?.originalAmountVnd).toBe(150_000n);
    expect(store.payables.find((p) => p.id === apAnId).outstandingAmountVnd).toBe(0n);
    expect(store.settlements.find((s) => s.id === set.id).snapshotHash).toBe(origHash);
  });

  it('TC23, TC29 / IT15–IT17: Concurrent finalize, post-finalize hold cap without hash mutation, payout FAILED/UNKNOWN & REVERSED', async () => {
    const apId = nextId();
    store.payables.push({
      id: apId,
      vendorId: VENDOR_AN_ID,
      vendorOrderId: nextId(),
      acceptanceRef: 'ap-settle-8m',
      contractVersionId: 'G1B-V1',
      basisType: 'SUPPLY_PRICE',
      basisAmountVnd: 8_000_000n,
      originalAmountVnd: 8_000_000n,
      outstandingAmountVnd: 8_000_000n,
      pendingAmountVnd: 0n,
      heldAmountVnd: 0n,
      availableAmountVnd: 8_000_000n,
      finalizedUnpaidAmountVnd: 0n,
      recognizedAt: new Date(),
      eligibleAt: new Date(),
      dueAt: new Date(Date.now() + 7 * 86400_000),
      version: 0,
    });
    store.debtLedgerEntries.push({
      id: nextId(),
      debtType: DebtType.AP,
      payableId: apId,
      entryType: DebtLedgerEntryType.AP_RECOGNIZED,
      signedAmountVnd: 8_000_000n,
      toBucket: DebtBucket.AVAILABLE,
      movementAmountVnd: 8_000_000n,
      idempotencyKey: `ap_rec:${apId}`,
      effectiveAt: new Date(),
    });

    await settlementService.createVendorBankAccount(VENDOR_AN_USER, {
      bankName: 'Techcombank',
      accountHolder: 'VENDOR AN',
      accountNumber: '1122334455',
    });

    const s1 = await settlementService.createSettlement(ADMIN_ID, {
      vendorId: VENDOR_AN_ID,
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
    });
    const c1 = await settlementService.calculateSettlement(ADMIN_ID, s1.id, s1.revision);

    // IT15: Two Admins concurrently finalize the same settlement -> 1 succeeds, 1 throws SETTLEMENT_ALREADY_FINALIZED
    const finResults = await Promise.allSettled([
      settlementService.finalizeSettlement(ADMIN_ID, s1.id, c1.revision),
      settlementService.finalizeSettlement(ADMIN_ID, s1.id, c1.revision),
    ]);
    const finOk = finResults.filter((r): r is PromiseFulfilledResult<any> => r.status === 'fulfilled');
    const finErr = finResults.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(finOk).toHaveLength(1);
    expect(finErr).toHaveLength(1);
    expect(finErr[0]!.reason).toMatchObject({ code: ErrorCode.SETTLEMENT_ALREADY_FINALIZED });

    const originalHash = finOk[0]!.value.snapshotHash;
    expect(originalHash).toMatch(/^[a-f0-9]{64}$/);

    // TC29 / IT16: Hold 1M after finalize 8M -> payout capped at 7M, snapshotHash unchanged
    await holdAdjustment.createHold(ADMIN_ID, {
      payableId: apId,
      disputeId: 'DISP-POST-FIN',
      heldAmountVnd: 1_000_000,
      reason: 'Tạm giữ sau chốt 1 triệu',
    });
    expect(store.settlements.find((s) => s.id === s1.id).snapshotHash).toBe(originalHash);
    expect(store.payables[0].finalizedUnpaidAmountVnd).toBe(7_000_000n);
    expect(store.payables[0].heldAmountVnd).toBe(1_000_000n);

    // Requesting 8M payout fails
    await expect(
      settlementService.initiatePayout(ADMIN_ID, s1.id, 'payout-too-high', {
        revision: finOk[0]!.value.revision,
        amountVnd: 8_000_000,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_COLLECTABLE });

    // Requesting 7M payout succeeds -> PROCESSING
    const p1 = await settlementService.initiatePayout(ADMIN_ID, s1.id, 'payout-7m-1', {
      revision: finOk[0]!.value.revision,
    });
    expect(p1.amountVnd).toBe(7_000_000n);

    // TC23 / IT17: UNKNOWN does NOT reduce AP and blocks duplicate payout
    await settlementService.reconcileOrResolvePayout(ADMIN_ID, p1.id, 'UNKNOWN', 'Bank timeout');
    expect(store.payables[0].outstandingAmountVnd).toBe(8_000_000n);
    expect(store.payables[0].finalizedUnpaidAmountVnd).toBe(7_000_000n);
    await expect(
      settlementService.initiatePayout(ADMIN_ID, s1.id, 'payout-7m-dup', {
        revision: finOk[0]!.value.revision,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.PAYOUT_IN_PROGRESS });

    // FAILED also keeps AP intact and allows new payout
    await settlementService.reconcileOrResolvePayout(ADMIN_ID, p1.id, 'FAILED', 'Transfer rejected');
    expect(store.payables[0].finalizedUnpaidAmountVnd).toBe(7_000_000n);

    // New payout -> SUCCEEDED -> REVERSED restores AP & logs audit
    const p2 = await settlementService.initiatePayout(ADMIN_ID, s1.id, 'payout-7m-2', {
      revision: finOk[0]!.value.revision,
    });
    const p2Succ = await settlementService.reconcileOrResolvePayout(
      ADMIN_ID,
      p2.id,
      'SUCCEEDED',
      'Bank confirmed',
    );
    expect(p2Succ.status).toBe(PayoutStatus.SUCCEEDED);
    expect(store.payables[0].finalizedUnpaidAmountVnd).toBe(0n);
    expect(store.payables[0].outstandingAmountVnd).toBe(1_000_000n); // 1M still held

    const p2Rev = await settlementService.reconcileOrResolvePayout(
      ADMIN_ID,
      p2.id,
      'REVERSED',
      'Bank bounced back',
    );
    expect(p2Rev.status).toBe(PayoutStatus.REVERSED);
    expect(store.payables[0].finalizedUnpaidAmountVnd).toBe(7_000_000n);
    expect(store.payables[0].outstandingAmountVnd).toBe(8_000_000n);
    expect(store.settlements.find((s) => s.id === s1.id).status).toBe(SettlementStatus.FINALIZED);
    expect(store.debtAuditEvents.some((a) => a.action === 'PAYOUT_REVERSED_EXCEPTION')).toBe(true);
  });

  // =========================================================================
  // BLOCK 5: TC25–TC28 & IT18–IT21
  // =========================================================================

  it('TC25, TC26 / IT18: Policy version snapshot preserved on existing order when NEW_POLICY issued; G3 unverified/non-effective agreement blocks adjustment', async () => {
    seedFixtureBudget(100_000_000n);
    const { accId, polId: polV1Id } = seedActiveBuyerAccount({
      buyerId: BUYER_A,
      limitVnd: 50_000_000n,
      termDays: 30,
    });

    // Order created under Policy v1 (termDays = 30)
    const qOld = makeStockQuote({
      buyerId: BUYER_A,
      groups: [{ vendorId: VENDOR_AN_ID, goodsVnd: 10_000_000, shipVnd: 0 }],
    });
    quoteContract.__register(qOld);
    const oldOrder = await createDebtOrder(BUYER_A, 'idem-pol-v1', {
      checkoutQuoteId: qOld.id,
      paymentMode: DebtPaymentMode.FULL_CREDIT,
    });
    expect(oldOrder.policyVersionId).toBe(polV1Id);

    // Vendor issues NEW_POLICY v2 (termDays = 15) and Buyer accepts v2
    const updatedAcc = await creditService.updateVendorCreditAccount(VENDOR_AN_USER, accId, {
      version: 0,
      action: 'NEW_POLICY',
      reason: 'Giảm kỳ hạn từ 30 xuống 15 ngày',
      policy: {
        creditLimitVnd: 60_000_000,
        minUpfrontBps: 3000,
        depositOnReceiptAllowed: true,
        minReceiptDepositBps: 3000,
        partialCreditAllowed: true,
        fullCreditAllowed: true,
        termDays: 15,
        effectiveFrom: '2026-11-01T00:00:00.000Z',
        overdueBlock: true,
        graceMinutes: 0,
      },
    });
    const polV2Id = updatedAcc.policyVersions[0]!.id;
    expect(polV2Id).not.toBe(polV1Id);

    await creditService.acceptPolicy(BUYER_A, {
      vendorId: VENDOR_AN_ID,
      policyVersionId: polV2Id,
      version: updatedAcc.version,
      accepted: true,
    });

    // New order uses v2 (termDays = 15)
    const qNew = makeStockQuote({
      buyerId: BUYER_A,
      groups: [{ vendorId: VENDOR_AN_ID, goodsVnd: 5_000_000, shipVnd: 0 }],
    });
    quoteContract.__register(qNew);
    const newOrder = await createDebtOrder(BUYER_A, 'idem-pol-v2', {
      checkoutQuoteId: qNew.id,
      paymentMode: DebtPaymentMode.FULL_CREDIT,
    });
    expect(newOrder.policyVersionId).toBe(polV2Id);

    // Deliver & accept both -> oldOrder AR retains v1 (30 days), newOrder AR gets v2 (15 days)
    for (const vo of [oldOrder.vendorOrders[0]!, newOrder.vendorOrders[0]!]) {
      await vendorOrdersService.readyToShip(VENDOR_AN_USER, vo.id);
      await vendorOrdersService.shipOrder(VENDOR_AN_USER, vo.id);
      await vendorOrdersService.markDelivered(VENDOR_AN_USER, vo.id);
      await vendorOrdersService.acceptDelivery(BUYER_A, vo.id, { acceptanceRef: `ACC-${vo.id}` });
    }
    const arOld = store.receivables.find((r) => r.vendorOrderId === oldOrder.vendorOrders[0]!.id);
    const arNew = store.receivables.find((r) => r.vendorOrderId === newOrder.vendorOrders[0]!.id);
    expect(arOld.policyVersionId).toBe(polV1Id);
    expect(arNew.policyVersionId).toBe(polV2Id);
    const diffDaysOld = Math.round((arOld.dueAt.getTime() - arOld.recognizedAt.getTime()) / 86400_000);
    const diffDaysNew = Math.round((arNew.dueAt.getTime() - arNew.recognizedAt.getTime()) / 86400_000);
    expect(diffDaysOld).toBeGreaterThanOrEqual(29);
    expect(diffDaysNew).toBeLessThanOrEqual(16);

    expect(store.payables).toHaveLength(0);
    const payment = await collection.createDebtPayment(BUYER_A, 'g3-verified-source', {
      vendorId: VENDOR_AN_ID,
      purpose: DebtPaymentPurpose.DEBT_COLLECTION,
      strategy: DebtCollectionStrategy.SELECTED,
      amountVnd: 1_000_000,
      receivableIds: [arOld.id],
    });
    await collection.resolveDebtPayment(payment.id, 'SUCCEEDED');

    // TC26 / IT18: G3 DebtAgreement PENDING_SIGNATURE blocks adjustment until EFFECTIVE
    const set = await settlementService.createSettlement(ADMIN_ID, {
      vendorId: VENDOR_AN_ID,
      periodStart: '2026-11-01',
      periodEnd: '2026-12-31',
    });
    const agreement = await settlementService.createDebtAgreement(ADMIN_ID, set.id, {
      revision: set.revision,
      type: DebtAgreementType.G3_A,
      reason: 'Biên bản bù trừ G3',
    });
    expect(agreement.status).toBe(DebtAgreementStatus.PENDING_SIGNATURE);

    const ap = store.payables[0];
    await expect(
      holdAdjustment.applyAdjustment(ADMIN_ID, {
        obligationType: DebtType.AP,
        obligationId: ap.id,
        decisionRef: `G3:${agreement.documentId}`,
        reasonCode: DebtAdjustmentReasonCode.MANUAL_CORRECTION,
        responsibility: DebtResponsibility.VENDOR,
        signedAmountVnd: -500_000,
        reason: 'Cố áp dụng khi G3 chưa ký',
        version: ap.version,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.INVALID_TRANSITION });
    expect(store.debtAdjustments).toHaveLength(0);

    // Once AgreementEffective arrives, adjustment succeeds
    await settlementService.applyAgreementEffective(agreement.documentId);
    const adjG3 = await holdAdjustment.applyAdjustment(ADMIN_ID, {
      obligationType: DebtType.AP,
      obligationId: ap.id,
      decisionRef: `G3:${agreement.documentId}`,
      reasonCode: DebtAdjustmentReasonCode.MANUAL_CORRECTION,
      responsibility: DebtResponsibility.VENDOR,
      signedAmountVnd: -500_000,
      reason: 'Áp dụng sau khi G3 EFFECTIVE',
      version: ap.version,
    });
    expect(adjG3.apReductionVnd).toBe(500_000n);
  });

  it('TC27 / IT19: Cross-tenant access throws 403 FORBIDDEN for Buyer and Vendor', async () => {
    seedFixtureBudget(100_000_000n);
    const { polId, accId } = seedActiveBuyerAccount({ buyerId: BUYER_A, limitVnd: 50_000_000n });
    seedActiveBuyerAccount({ buyerId: BUYER_B, limitVnd: 50_000_000n });

    const arA = nextId();
    store.receivables.push({
      id: arA,
      buyerId: BUYER_A,
      vendorOrderId: nextId(),
      acceptanceRef: 'ar-tenant-a',
      creditAccountId: store.creditPolicyVersions.find((policy) => policy.id === polId)!.accountId,
      creditorVendorId: VENDOR_AN_ID,
      policyVersionId: polId,
      paymentMode: DebtPaymentMode.FULL_CREDIT,
      originalAmountVnd: 1_000_000n,
      outstandingAmountVnd: 1_000_000n,
      disputedAmountVnd: 0n,
      recognizedAt: new Date(),
      dueAt: new Date(Date.now() + 86400_000 * 10),
      originalDueAt: new Date(Date.now() + 86400_000 * 10),
      recordStatus: DebtRecordStatus.OPEN,
      version: 0,
    });

    await expect(collection.getBuyerDebtDetail(BUYER_B, arA)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
    await expect(
      extensionReport.requestExtension(BUYER_B, arA, {
        requestedDueAt: new Date(Date.now() + 86400_000 * 20).toISOString(),
        reason: 'Cross tenant',
        version: 0,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    const setAn = await settlementService.createSettlement(ADMIN_ID, {
      vendorId: VENDOR_AN_ID,
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
    });
    await expect(
      settlementService.getVendorSettlementDetail(VENDOR_BINH_USER, setAn.id),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    await expect(
      settlementService.vendorConfirmSettlement(VENDOR_BINH_USER, setAn.id, setAn.revision),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });

  it('TC28 / IT20 & IT21: Ledger mismatch throws 409 LEDGER_MISMATCH and rolls back transaction atomically', async () => {
    const arId = nextId();
    store.receivables.push({
      id: arId,
      buyerId: BUYER_A,
      vendorOrderId: nextId(),
      acceptanceRef: 'ar-corrupt',
      policyVersionId: nextId(),
      paymentMode: DebtPaymentMode.PARTIAL_CREDIT,
      originalAmountVnd: 5_000_000n,
      outstandingAmountVnd: 5_000_000n, // cached balance = 5M
      disputedAmountVnd: 0n,
      recognizedAt: new Date(),
      dueAt: new Date(Date.now() + 86400_000 * 10),
      originalDueAt: new Date(Date.now() + 86400_000 * 10),
      recordStatus: DebtRecordStatus.OPEN,
      version: 0,
    });
    // Corrupt ledger sum (4M instead of 5M) simulating direct tampered cached balance/ledger
    store.debtLedgerEntries.push({
      id: nextId(),
      debtType: DebtType.AR,
      receivableId: arId,
      entryType: DebtLedgerEntryType.AR_RECOGNIZED,
      signedAmountVnd: 4_000_000n,
      idempotencyKey: `ar_rec:${arId}`,
      effectiveAt: new Date(),
    });

    const ledgerCountBefore = store.debtLedgerEntries.length;

    await expect(
      holdAdjustment.applyAdjustment(ADMIN_ID, {
        obligationType: DebtType.AR,
        obligationId: arId,
        decisionRef: 'DEC-ROLLBACK-1',
        reasonCode: DebtAdjustmentReasonCode.MANUAL_CORRECTION,
        responsibility: DebtResponsibility.KAGGRI,
        signedAmountVnd: -1_000_000,
        reason: 'Trigger ledger mismatch rollback',
        version: 0,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.LEDGER_MISMATCH });

    // Rollback verified: neither cached balance nor ledger entries nor adjustment persisted!
    expect(store.receivables[0].outstandingAmountVnd).toBe(5_000_000n);
    expect(store.debtLedgerEntries).toHaveLength(ledgerCountBefore);
    expect(store.debtAdjustments).toHaveLength(0);
  });

  it('TC31, IT11 (excess unapplied), IT15 (stale revision), & TC27 (order/payment 403): Failed deposit blocks shipping, excess payment records unapplied without negative AR, stale finalize returns 409 STALE_VERSION', async () => {
    seedFixtureBudget(100_000_000n);
    const { polId, accId } = seedActiveBuyerAccount({ buyerId: BUYER_A, limitVnd: 50_000_000n });
    seedActiveBuyerAccount({ buyerId: BUYER_B, limitVnd: 50_000_000n });

    // TC31: DEPOSIT_ON_RECEIPT with failed deposit -> Vendor cannot readyToShip / ship
    const q = makeStockQuote({
      buyerId: BUYER_A,
      groups: [{ vendorId: VENDOR_AN_ID, goodsVnd: 10_000_000, shipVnd: 500_000 }],
    });
    quoteContract.__register(q);
    const po = await createDebtOrder(BUYER_A, 'idem-tc31', {
      checkoutQuoteId: q.id,
      paymentMode: DebtPaymentMode.DEPOSIT_ON_RECEIPT,
      upfrontBps: 3000,
    });
    await paymentContract.applyPaymentFailed(po.id, 'PAYOS-FAIL-1', 'INSUFFICIENT_FUNDS');
    await expect(
      vendorOrdersService.readyToShip(VENDOR_AN_USER, po.vendorOrders[0]!.id),
    ).rejects.toMatchObject({ code: ErrorCode.INVALID_ORDER_TRANSITION });

    // TC27: Buyer B cannot view Buyer A order, Vendor Binh cannot view Vendor An order
    await expect(ordersService.getBuyerOrderDetail(BUYER_B, po.id)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
    await expect(
      vendorOrdersService.getVendorOrderDetail(VENDOR_BINH_USER, po.vendorOrders[0]!.id),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    // IT11: Excess payment when AR reduced before callback -> appliedAmount=3M, unappliedAmount=2M, AR=0 (never negative)
    const arId = nextId();
    store.receivables.push({
      id: arId,
      buyerId: BUYER_A,
      vendorOrderId: seedAcceptedVendorOrder(5_000_000n),
      acceptanceRef: 'ar-unapplied',
      creditAccountId: store.creditPolicyVersions.find((policy) => policy.id === polId)!.accountId,
      creditorVendorId: VENDOR_AN_ID,
      policyVersionId: polId,
      paymentMode: DebtPaymentMode.FULL_CREDIT,
      originalAmountVnd: 5_000_000n,
      outstandingAmountVnd: 5_000_000n,
      disputedAmountVnd: 0n,
      recognizedAt: new Date(),
      dueAt: new Date(Date.now() + 86400_000 * 10),
      originalDueAt: new Date(Date.now() + 86400_000 * 10),
      recordStatus: DebtRecordStatus.OPEN,
      version: 0,
    });
    store.debtLedgerEntries.push({
      id: nextId(),
      debtType: DebtType.AR,
      receivableId: arId,
      entryType: DebtLedgerEntryType.AR_RECOGNIZED,
      signedAmountVnd: 5_000_000n,
      idempotencyKey: `ar_rec:${arId}`,
      effectiveAt: new Date(),
    });
    const dp5 = await collection.createDebtPayment(BUYER_A, 'dp-excess-5m', {
      vendorId: VENDOR_AN_ID,
      purpose: DebtPaymentPurpose.DEBT_COLLECTION,
      strategy: DebtCollectionStrategy.SELECTED,
      amountVnd: 5_000_000,
      receivableIds: [arId],
    });
    await expect(collection.getBuyerDebtPaymentDetail(BUYER_B, dp5.id)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });

    // Reduce AR by 2M before payment callback arrives
    await holdAdjustment.applyAdjustment(ADMIN_ID, {
      obligationType: DebtType.AR,
      obligationId: arId,
      decisionRef: 'DEC-UNAPPLIED-2M',
      reasonCode: DebtAdjustmentReasonCode.SHORT_DELIVERY,
      responsibility: DebtResponsibility.VENDOR,
      signedAmountVnd: -2_000_000,
      reason: 'Giảm AR trước khi callback thu nợ về',
      version: 0,
    });

    const settledDp = await collection.resolveDebtPayment(dp5.id, 'SUCCEEDED', SYSTEM_DEBT_ACTOR);
    expect(settledDp.appliedAmountVnd).toBe(3_000_000n);
    expect(settledDp.unappliedAmountVnd).toBe(2_000_000n);
    expect(store.receivables.find((r) => r.id === arId).outstandingAmountVnd).toBe(0n);

    // IT15: Stale revision on finalizeSettlement -> 409 STALE_VERSION
    const apId = nextId();
    store.payables.push({
      id: apId,
      vendorId: VENDOR_AN_ID,
      vendorOrderId: nextId(),
      acceptanceRef: 'ap-stale-rev',
      contractVersionId: 'G1B-V1',
      basisType: 'SUPPLY_PRICE',
      basisAmountVnd: 2_000_000n,
      originalAmountVnd: 2_000_000n,
      outstandingAmountVnd: 2_000_000n,
      pendingAmountVnd: 0n,
      heldAmountVnd: 0n,
      availableAmountVnd: 2_000_000n,
      finalizedUnpaidAmountVnd: 0n,
      recognizedAt: new Date(),
      eligibleAt: new Date(),
      dueAt: new Date(Date.now() + 7 * 86400_000),
      version: 0,
    });
    store.debtLedgerEntries.push({
      id: nextId(),
      debtType: DebtType.AP,
      payableId: apId,
      entryType: DebtLedgerEntryType.AP_RECOGNIZED,
      signedAmountVnd: 2_000_000n,
      toBucket: DebtBucket.AVAILABLE,
      movementAmountVnd: 2_000_000n,
      idempotencyKey: `ap_rec:${apId}`,
      effectiveAt: new Date(),
    });
    const setStale = await settlementService.createSettlement(ADMIN_ID, {
      vendorId: VENDOR_AN_ID,
      periodStart: '2026-10-01',
      periodEnd: '2026-10-31',
    });
    const calcStale = await settlementService.calculateSettlement(ADMIN_ID, setStale.id, setStale.revision);
    await expect(
      settlementService.finalizeSettlement(ADMIN_ID, setStale.id, calcStale.revision - 1),
    ).rejects.toMatchObject({ code: ErrorCode.STALE_VERSION });
  });
});
