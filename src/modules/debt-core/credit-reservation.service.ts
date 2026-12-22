import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-code.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { CreditReservation } from '../../generated/prisma/client.js';
import {
  CreditAccountStatus,
  CreditReservationStatus,
  DebtPaymentMode,
  DebtRecordStatus,
  PaymentAttemptStatus,
  PaymentStatus,
  PaymentSummaryStatus,
} from '../../generated/prisma/enums.js';
import type { PrismaTransactionClient } from '../cart/contracts/checkout-quote.contract.js';
import { lockParentOrder } from '../orders/services/order-lock.js';
import { computeReceiptBalanceTerms } from './debt-allocation.util.js';
import { lockCreditAccounts, lockVendorOrders } from './debt-lock.js';

export const ACTIVE_RESERVATION_STATUSES: CreditReservationStatus[] = [
  CreditReservationStatus.RESERVED,
  CreditReservationStatus.COMMITTED,
  CreditReservationStatus.PARTIALLY_CONSUMED,
];

export interface AccountExposureSummary {
  outstandingAmountVnd: number;
  reservedAmountVnd: number;
  totalExposureVnd: number;
}

export interface ReserveForOrderVendorItem {
  vendorOrderId: string;
  vendorId?: string;
  goodsAmountVnd: number;
  paymentMode?: DebtPaymentMode;
  upfrontBps?: number;
  creditAmountVnd?: number;
  policyVersionId?: string | null;
}

export interface ReserveForOrderParams {
  buyerId: string;
  checkoutAttemptId: string;
  paymentMode?: DebtPaymentMode;
  upfrontBps?: number;
  policyVersionId?: string;
  expiresAt: Date;
  vendorOrders: ReserveForOrderVendorItem[];
}

export interface ReserveForOrderResult {
  accountId: string | null;
  policyVersionId: string | null;
  requiredCreditVnd: number;
  totalUpfrontGoodsVnd: number;
  upfrontGoodsByVendorOrder: Map<string, number>;
  reservations: CreditReservation[];
}

export function toSafeVndNumber(value: bigint | number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number') return value;
  const num = Number(value);
  if (!Number.isSafeInteger(num)) {
    throw new AppException(
      ErrorCode.INVALID_AMOUNT,
      'Giá trị VND vượt quá giới hạn số nguyên an toàn',
      HttpStatus.INTERNAL_SERVER_ERROR,
    );
  }
  return num;
}

@Injectable()
export class CreditReservationService {
  private readonly defaultBudgetVnd: number;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    const rawBudget = config.get<string | number>('DEFAULT_PLATFORM_CREDIT_BUDGET_VND');
    this.defaultBudgetVnd = rawBudget ? Number(rawBudget) : 100_000_000;
  }

  /**
   * Đảm bảo bản ghi ngân sách tín dụng toàn sàn ('GLOBAL') tồn tại.
   */
  async ensureBudgetRow(client: PrismaTransactionClient | PrismaService = this.prisma) {
    const existing = await client.creditBudget.findUnique({
      where: { singletonKey: 'GLOBAL' },
    });
    if (existing) return existing;

    try {
      return await client.creditBudget.create({
        data: {
          singletonKey: 'GLOBAL',
          limitAmountVnd: BigInt(this.defaultBudgetVnd),
          enabled: true,
        },
      });
    } catch (error: any) {
      if (error?.code === 'P2002') {
        return client.creditBudget.findUniqueOrThrow({
          where: { singletonKey: 'GLOBAL' },
        });
      }
      throw error;
    }
  }

  /**
   * Tính tổng phơi nhiễm tín dụng toàn sàn = tổng AR đang mở + tổng giữ chỗ còn hiệu lực.
   */
  async computeExposure(tx: PrismaTransactionClient | PrismaService = this.prisma): Promise<number> {
    const [arAgg, resAgg] = await Promise.all([
      tx.receivable.aggregate({
        where: { recordStatus: DebtRecordStatus.OPEN },
        _sum: { outstandingAmountVnd: true },
      }),
      tx.creditReservation.aggregate({
        where: { status: { in: ACTIVE_RESERVATION_STATUSES } },
        _sum: { remainingAmountVnd: true },
      }),
    ]);

    return (
      toSafeVndNumber(arAgg._sum.outstandingAmountVnd) +
      toSafeVndNumber(resAgg._sum.remainingAmountVnd)
    );
  }

  /**
   * Tính phơi nhiễm tín dụng hiện tại của một tài khoản Buyer-Vendor (AR đang mở + giữ chỗ còn hiệu lực).
   */
  async computeAccountExposure(
    tx: PrismaTransactionClient | PrismaService,
    accountId: string,
    _buyerId?: string,
  ): Promise<AccountExposureSummary> {
    const [arAgg, resAgg] = await Promise.all([
      tx.receivable.aggregate({
        where: { creditAccountId: accountId, recordStatus: DebtRecordStatus.OPEN },
        _sum: { outstandingAmountVnd: true },
      }),
      tx.creditReservation.aggregate({
        where: { accountId, status: { in: ACTIVE_RESERVATION_STATUSES } },
        _sum: { remainingAmountVnd: true },
      }),
    ]);

    const outstandingAmountVnd = toSafeVndNumber(arAgg._sum.outstandingAmountVnd);
    const reservedAmountVnd = toSafeVndNumber(resAgg._sum.remainingAmountVnd);

    return {
      outstandingAmountVnd,
      reservedAmountVnd,
      totalExposureVnd: outstandingAmountVnd + reservedAmountVnd,
    };
  }

  /**
   * Tính tổng dư nợ AR quá hạn của một tài khoản tín dụng (có tính thời gian ân hạn graceMinutes).
   */
  async computeOverdueAmountVnd(
    tx: PrismaTransactionClient | PrismaService,
    accountId: string,
    graceMinutes: number,
    now: Date = new Date(),
  ): Promise<number> {
    const safeGrace = Math.max(0, graceMinutes);
    const cutoff = new Date(now.getTime() - safeGrace * 60_000);
    const overdueAgg = await tx.receivable.aggregate({
      where: {
        creditAccountId: accountId,
        recordStatus: DebtRecordStatus.OPEN,
        outstandingAmountVnd: { gt: 0n },
        dueAt: { lt: cutoff },
      },
      _sum: { outstandingAmountVnd: true },
    });

    return toSafeVndNumber(overdueAgg._sum.outstandingAmountVnd);
  }

  /**
   * Giữ hạn mức tín dụng nguyên tử theo từng cặp (buyerId, vendorId) trong cùng transaction tạo đơn.
   * Thứ tự khóa cố định: credit_accounts (theo UUID tăng dần) -> vendor_orders (theo UUID tăng dần).
   */
  async reserveForOrder(
    tx: PrismaTransactionClient,
    params: ReserveForOrderParams,
  ): Promise<ReserveForOrderResult> {
    const upfrontGoodsByVendorOrder = new Map<string, number>();
    const creditItemsByVendor = new Map<
      string,
      Array<{
        vendorOrderId: string;
        vendorId: string;
        goodsAmountVnd: number;
        paymentMode: DebtPaymentMode;
        upfrontBps: number | undefined;
        creditAmountVnd: number | undefined;
        policyVersionId: string | undefined;
      }>
    >();

    for (const vo of params.vendorOrders) {
      const mode = vo.paymentMode ?? params.paymentMode ?? DebtPaymentMode.FULL_PAYMENT;
      if (mode === DebtPaymentMode.FULL_PAYMENT) {
        upfrontGoodsByVendorOrder.set(vo.vendorOrderId, vo.goodsAmountVnd);
        continue;
      }

      let resolvedVendorId = vo.vendorId;
      if (!resolvedVendorId) {
        const voRow = await tx.vendorOrder.findUnique({
          where: { id: vo.vendorOrderId },
          select: { vendorId: true },
        });
        resolvedVendorId = voRow?.vendorId;
      }

      if (!resolvedVendorId) {
        throw new AppException(
          ErrorCode.ORDER_NOT_FOUND,
          'Không tìm thấy thông tin nhà cung cấp của đơn hàng con',
          HttpStatus.NOT_FOUND,
        );
      }

      const list = creditItemsByVendor.get(resolvedVendorId) ?? [];
      list.push({
        vendorOrderId: vo.vendorOrderId,
        vendorId: resolvedVendorId,
        goodsAmountVnd: vo.goodsAmountVnd,
        paymentMode: mode,
        upfrontBps: vo.upfrontBps ?? params.upfrontBps,
        creditAmountVnd: vo.creditAmountVnd,
        policyVersionId: vo.policyVersionId ?? params.policyVersionId,
      });
      creditItemsByVendor.set(resolvedVendorId, list);
    }

    if (creditItemsByVendor.size === 0) {
      const totalGoodsVnd = params.vendorOrders.reduce((acc, vo) => acc + vo.goodsAmountVnd, 0);
      return {
        accountId: null,
        policyVersionId: null,
        requiredCreditVnd: 0,
        totalUpfrontGoodsVnd: totalGoodsVnd,
        upfrontGoodsByVendorOrder,
        reservations: [],
      };
    }

    const sortedVendorIds = [...creditItemsByVendor.keys()].sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0,
    );

    const accountLookupByVendor = new Map<string, string>();
    for (const vendorId of sortedVendorIds) {
      const lookup = await tx.creditAccount.findUnique({
        where: {
          buyerId_vendorId: {
            buyerId: params.buyerId,
            vendorId,
          },
        },
        select: { id: true },
      });

      if (!lookup) {
        throw new AppException(
          ErrorCode.CREDIT_NOT_APPROVED,
          'Tài khoản người mua chưa được nhà cung cấp cấp hạn mức mua chịu',
          HttpStatus.CONFLICT,
          { vendorId },
        );
      }
      accountLookupByVendor.set(vendorId, lookup.id);
    }

    await lockCreditAccounts(tx, [...accountLookupByVendor.values()]);

    const now = new Date();
    const pendingCreations: Array<{
      accountId: string;
      vendorOrderId: string;
      policyVersionId: string;
      creditVo: number;
    }> = [];

    let firstAccountId: string | null = null;
    let firstPolicyVersionId: string | null = null;
    let totalRequiredCreditVnd = 0;
    let totalUpfrontGoodsVnd = 0;

    for (const vo of params.vendorOrders) {
      const upfront = upfrontGoodsByVendorOrder.get(vo.vendorOrderId);
      if (upfront !== undefined) {
        totalUpfrontGoodsVnd += upfront;
      }
    }

    for (const vendorId of sortedVendorIds) {
      const accountId = accountLookupByVendor.get(vendorId)!;
      const account = await tx.creditAccount.findUnique({
        where: { id: accountId },
        include: { activePolicyVersion: true },
      });

      if (!account) {
        throw new AppException(
          ErrorCode.CREDIT_NOT_APPROVED,
          'Tài khoản người mua chưa được cấp hạn mức mua chịu',
          HttpStatus.CONFLICT,
          { vendorId },
        );
      }

      if (account.status === CreditAccountStatus.PENDING_ACCEPTANCE) {
        throw new AppException(
          ErrorCode.POLICY_NOT_ACCEPTED,
          'Bạn cần xác nhận chấp nhận chính sách tín dụng trước khi mua chịu',
          HttpStatus.CONFLICT,
          { vendorId },
        );
      }

      if (account.status === CreditAccountStatus.SUSPENDED) {
        throw new AppException(
          ErrorCode.CREDIT_SUSPENDED,
          'Tài khoản mua chịu đang bị tạm đình chỉ',
          HttpStatus.CONFLICT,
          { vendorId },
        );
      }

      if (account.status !== CreditAccountStatus.ACTIVE) {
        throw new AppException(
          ErrorCode.CREDIT_NOT_APPROVED,
          'Tài khoản mua chịu hiện không ở trạng thái hoạt động',
          HttpStatus.CONFLICT,
          { vendorId },
        );
      }

      const policy = account.activePolicyVersion;
      if (!policy || !policy.acceptedAt) {
        throw new AppException(
          ErrorCode.POLICY_NOT_ACCEPTED,
          'Chính sách tín dụng hiện tại chưa được người mua chấp nhận',
          HttpStatus.CONFLICT,
          { vendorId },
        );
      }

      if (policy.effectiveFrom > now || (policy.effectiveTo && policy.effectiveTo <= now)) {
        throw new AppException(
          ErrorCode.CREDIT_NOT_APPROVED,
          'Chính sách tín dụng hiện không còn hiệu lực',
          HttpStatus.CONFLICT,
          { vendorId },
        );
      }

      if (policy.overdueBlock) {
        const overdueVnd = await this.computeOverdueAmountVnd(
          tx,
          account.id,
          policy.graceMinutes,
          now,
        );
        if (overdueVnd > 0) {
          throw new AppException(
            ErrorCode.OVERDUE_DEBT,
            'Tài khoản đang có công nợ quá hạn với nhà cung cấp, không thể tạo đơn mua chịu mới',
            HttpStatus.CONFLICT,
            { vendorId, overdueAmountVnd: overdueVnd },
          );
        }
      }

      const groupItems = creditItemsByVendor.get(vendorId)!;
      let vendorRequiredCreditVnd = 0;

      for (const item of groupItems) {
        if (item.policyVersionId && item.policyVersionId !== policy.id) {
          throw new AppException(
            ErrorCode.SNAPSHOT_CHANGED,
            'Phiên bản chính sách tín dụng đã thay đổi, vui lòng tải lại báo giá thanh toán',
            HttpStatus.CONFLICT,
            { vendorId, vendorOrderId: item.vendorOrderId },
          );
        }

        let creditVo: number;
        let upfrontVo: number;

        if (item.creditAmountVnd !== undefined) {
          creditVo = item.creditAmountVnd;
          upfrontVo = item.goodsAmountVnd - creditVo;
        } else {
          const terms = computeReceiptBalanceTerms(
            item.goodsAmountVnd,
            0,
            item.paymentMode,
            item.upfrontBps,
            policy,
          );
          creditVo = terms.creditAmountVnd;
          upfrontVo = terms.upfrontGoodsVnd;
        }

        upfrontGoodsByVendorOrder.set(item.vendorOrderId, upfrontVo);
        totalUpfrontGoodsVnd += upfrontVo;
        vendorRequiredCreditVnd += creditVo;

        if (creditVo > 0) {
          pendingCreations.push({
            accountId: account.id,
            vendorOrderId: item.vendorOrderId,
            policyVersionId: policy.id,
            creditVo,
          });
        }
      }

      const accountExposure = await this.computeAccountExposure(tx, account.id, params.buyerId);
      const creditLimitVnd = toSafeVndNumber(account.creditLimitVnd);
      const availableCreditVnd = Math.max(0, creditLimitVnd - accountExposure.totalExposureVnd);

      if (vendorRequiredCreditVnd > availableCreditVnd) {
        throw new AppException(
          ErrorCode.CREDIT_LIMIT_EXCEEDED,
          'Hạn mức tín dụng khả dụng không đủ cho đơn hàng này',
          HttpStatus.CONFLICT,
          {
            vendorId,
            vendorOrderId: groupItems[0]!.vendorOrderId,
            availableCreditVnd,
            requiredCreditVnd: vendorRequiredCreditVnd,
          },
        );
      }

      totalRequiredCreditVnd += vendorRequiredCreditVnd;
      if (!firstAccountId) firstAccountId = account.id;
      if (!firstPolicyVersionId) firstPolicyVersionId = policy.id;
    }

    const vendorOrderIds = params.vendorOrders.map((vo) => vo.vendorOrderId);
    await lockVendorOrders(tx, vendorOrderIds);

    const reservations: CreditReservation[] = [];
    for (const pending of pendingCreations) {
      const reservation = await tx.creditReservation.create({
        data: {
          accountId: pending.accountId,
          vendorOrderId: pending.vendorOrderId,
          policyVersionId: pending.policyVersionId,
          checkoutAttemptId: params.checkoutAttemptId,
          reservedAmountVnd: BigInt(pending.creditVo),
          remainingAmountVnd: BigInt(pending.creditVo),
          status: CreditReservationStatus.RESERVED,
          expiresAt: params.expiresAt,
          sourceKey: `${pending.vendorOrderId}:${params.checkoutAttemptId}`,
        },
      });
      reservations.push(reservation);
    }

    return {
      accountId: firstAccountId,
      policyVersionId: firstPolicyVersionId,
      requiredCreditVnd: totalRequiredCreditVnd,
      totalUpfrontGoodsVnd,
      upfrontGoodsByVendorOrder,
      reservations,
    };
  }

  /**
   * Chuyển các reservation RESERVED của đơn cha sang COMMITTED khi đã xác nhận điều kiện tài chính.
   */
  async commitReservationsForOrder(
    tx: PrismaTransactionClient,
    parentOrderId: string,
  ): Promise<number> {
    const pending = await tx.creditReservation.findMany({
      where: {
        vendorOrder: { parentOrderId },
        status: CreditReservationStatus.RESERVED,
      },
      select: { id: true, accountId: true, vendorOrderId: true },
    });

    if (pending.length === 0) return 0;

    await lockCreditAccounts(
      tx,
      pending.map((r) => r.accountId),
    );
    await lockVendorOrders(
      tx,
      pending.map((r) => r.vendorOrderId),
    );

    const updated = await tx.creditReservation.updateMany({
      where: {
        vendorOrder: { parentOrderId },
        status: CreditReservationStatus.RESERVED,
      },
      data: {
        status: CreditReservationStatus.COMMITTED,
        committedAt: new Date(),
      },
    });

    return updated.count;
  }

  /**
   * Giải phóng toàn bộ reservation RESERVED | COMMITTED của một đơn cha (idempotent).
   */
  async releaseReservationsForOrder(
    tx: PrismaTransactionClient,
    parentOrderId: string,
    targetStatus: 'RELEASED' | 'EXPIRED',
  ): Promise<number> {
    if (
      targetStatus !== CreditReservationStatus.RELEASED &&
      targetStatus !== CreditReservationStatus.EXPIRED
    ) {
      throw new AppException(
        ErrorCode.INVALID_TRANSITION,
        'Trạng thái giải phóng giữ chỗ hạn mức không hợp lệ',
        HttpStatus.CONFLICT,
      );
    }

    const active = await tx.creditReservation.findMany({
      where: {
        vendorOrder: { parentOrderId },
        status: {
          in: [CreditReservationStatus.RESERVED, CreditReservationStatus.COMMITTED],
        },
      },
      select: { id: true, accountId: true, vendorOrderId: true },
    });

    if (active.length === 0) return 0;

    await lockCreditAccounts(
      tx,
      active.map((r) => r.accountId),
    );
    await lockVendorOrders(
      tx,
      active.map((r) => r.vendorOrderId),
    );

    const updated = await tx.creditReservation.updateMany({
      where: {
        vendorOrder: { parentOrderId },
        status: {
          in: [CreditReservationStatus.RESERVED, CreditReservationStatus.COMMITTED],
        },
      },
      data: {
        status: targetStatus,
        remainingAmountVnd: 0n,
        releasedAt: new Date(),
      },
    });

    return updated.count;
  }

  /**
   * Quét và hết hạn các giữ chỗ RESERVED đã quá expiresAt nếu đơn không có giao dịch thanh toán đang chờ/đã thành công.
   */
  async expireStaleReservations(now: Date = new Date()): Promise<number> {
    const candidates = await this.prisma.creditReservation.findMany({
      where: {
        status: CreditReservationStatus.RESERVED,
        expiresAt: { lt: now },
      },
      select: {
        id: true,
        accountId: true,
        vendorOrderId: true,
        vendorOrder: {
          select: { parentOrderId: true },
        },
      },
    });

    if (candidates.length === 0) return 0;

    const byParentOrder = new Map<
      string,
      Array<{ id: string; accountId: string; vendorOrderId: string }>
    >();
    for (const item of candidates) {
      const poId = item.vendorOrder.parentOrderId;
      const list = byParentOrder.get(poId) ?? [];
      list.push({ id: item.id, accountId: item.accountId, vendorOrderId: item.vendorOrderId });
      byParentOrder.set(poId, list);
    }

    let expiredTotal = 0;

    for (const [parentOrderId, items] of byParentOrder.entries()) {
      const count = await this.prisma.$transaction(async (tx) => {
        await lockParentOrder(tx, parentOrderId);
        await lockCreditAccounts(
          tx,
          items.map((i) => i.accountId),
        );
        await lockVendorOrders(
          tx,
          items.map((i) => i.vendorOrderId),
        );

        const parentOrder = await tx.parentOrder.findUnique({
          where: { id: parentOrderId },
          select: {
            id: true,
            paymentStatus: true,
            payment: {
              select: {
                status: true,
                attempts: {
                  where: { status: PaymentAttemptStatus.PENDING },
                  select: { id: true },
                },
              },
            },
          },
        });

        if (!parentOrder) return 0;

        // Không hết hạn khi thanh toán đã thành công hoặc đang có giao dịch chờ xác minh (PENDING/UNKNOWN)
        if (
          parentOrder.paymentStatus === PaymentStatus.SUCCEEDED ||
          parentOrder.paymentStatus === PaymentStatus.PARTIALLY_PAID ||
          parentOrder.payment?.status === PaymentSummaryStatus.PENDING ||
          (parentOrder.payment?.attempts?.length ?? 0) > 0
        ) {
          return 0;
        }

        const updated = await tx.creditReservation.updateMany({
          where: {
            id: { in: items.map((i) => i.id) },
            status: CreditReservationStatus.RESERVED,
            expiresAt: { lt: now },
          },
          data: {
            status: CreditReservationStatus.EXPIRED,
            remainingAmountVnd: 0n,
            releasedAt: now,
          },
        });

        return updated.count;
      });

      expiredTotal += count;
    }

    return expiredTotal;
  }
}
