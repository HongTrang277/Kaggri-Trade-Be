import { createHash } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-code.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  DebtPaymentMode,
  OrderActorType,
  PaymentPolicyInheritanceMode,
} from '../../generated/prisma/enums.js';
import type { PrismaTransactionClient } from '../cart/contracts/checkout-quote.contract.js';
import type {
  AdminVendorPaymentPolicyQueryDto,
  UpdateProductPaymentPolicyDto,
  UpdateVendorPaymentPolicyDto,
} from './dto/credit.dto.js';

export interface StoreSalesPaymentPolicyDto {
  id: string | null;
  vendorId?: string;
  versionNo: number;
  receiptDepositMinBps: number;
  partialCreditEnabled: boolean;
  partialMinUpfrontBps: number | null;
  partialMaxTermDays: number | null;
  fullCreditEnabled: boolean;
  fullMaxTermDays: number | null;
  fullPaymentRequired: true;
  depositOnReceiptRequired: true;
  effectiveFrom: string | null;
  effectiveTo: string | null;
}

export interface ProductPaymentPolicyRef {
  productId: string;
  policyVersionId: string | null;
  versionNo: number;
  inheritanceMode: PaymentPolicyInheritanceMode;
}

export interface ResolvedVendorOrderSalesPolicy {
  vendorId: string;
  storePolicyVersionId: string | null;
  storePolicyVersionNo: number;
  supportedModes: DebtPaymentMode[];
  effectiveReceiptMinBps: number;
  effectivePartialMinUpfrontBps: number | null;
  effectivePartialMaxTermDays: number | null;
  effectiveFullMaxTermDays: number | null;
  productPolicyRefs: ProductPaymentPolicyRef[];
  policyFingerprint: string;
}

function isValidRateBps(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 9999;
}

function isValidPositiveTerm(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function minNullable(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.min(a, b);
}

@Injectable()
export class SalesPaymentPolicyService {
  constructor(private readonly prisma: PrismaService) {}

  private async requireVendorProfile(
    vendorUserId: string,
    client: PrismaTransactionClient | PrismaService = this.prisma,
  ) {
    const vendor = await client.vendorProfile.findUnique({
      where: { userId: vendorUserId },
      select: { id: true, userId: true, displayName: true },
    });
    if (!vendor) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Không tìm thấy hồ sơ nhà cung cấp cho tài khoản này',
        HttpStatus.FORBIDDEN,
      );
    }
    return vendor;
  }

  private mapStorePolicy(
    vendorId: string,
    row: {
      id: string;
      versionNo: number;
      receiptDepositMinBps: number;
      partialCreditEnabled: boolean;
      partialMinUpfrontBps: number | null;
      partialMaxTermDays: number | null;
      fullCreditEnabled: boolean;
      fullMaxTermDays: number | null;
      effectiveFrom: Date;
      effectiveTo: Date | null;
    } | null,
  ): StoreSalesPaymentPolicyDto {
    if (!row) {
      return {
        id: null,
        vendorId,
        versionNo: 0,
        receiptDepositMinBps: 3000,
        partialCreditEnabled: false,
        partialMinUpfrontBps: null,
        partialMaxTermDays: null,
        fullCreditEnabled: false,
        fullMaxTermDays: null,
        fullPaymentRequired: true,
        depositOnReceiptRequired: true,
        effectiveFrom: null,
        effectiveTo: null,
      };
    }

    return {
      id: row.id,
      vendorId,
      versionNo: row.versionNo,
      receiptDepositMinBps: row.receiptDepositMinBps,
      partialCreditEnabled: row.partialCreditEnabled,
      partialMinUpfrontBps: row.partialMinUpfrontBps,
      partialMaxTermDays: row.partialMaxTermDays,
      fullCreditEnabled: row.fullCreditEnabled,
      fullMaxTermDays: row.fullMaxTermDays,
      fullPaymentRequired: true,
      depositOnReceiptRequired: true,
      effectiveFrom: row.effectiveFrom.toISOString(),
      effectiveTo: row.effectiveTo ? row.effectiveTo.toISOString() : null,
    };
  }

  /**
   * Lấy chính sách thanh toán hiệu lực của cửa hàng theo vendorId (hoặc baseline mặc định).
   */
  async getEffectiveStorePolicyByVendorId(
    vendorId: string,
    tx: PrismaTransactionClient | PrismaService = this.prisma,
  ): Promise<StoreSalesPaymentPolicyDto> {
    const active = await tx.salesPaymentPolicyVersion.findFirst({
      where: { vendorId, effectiveTo: null },
      orderBy: { versionNo: 'desc' },
    });
    return this.mapStorePolicy(vendorId, active);
  }

  /**
   * Vendor xem chính sách thanh toán cửa hàng hiện hành.
   */
  async getVendorPaymentPolicy(vendorUserId: string): Promise<StoreSalesPaymentPolicyDto> {
    const vendor = await this.requireVendorProfile(vendorUserId);
    return this.getEffectiveStorePolicyByVendorId(vendor.id);
  }

  async assertStorePolicyConfigured(vendorId: string, client: PrismaTransactionClient | PrismaService = this.prisma): Promise<void> {
    const policy = await this.getEffectiveStorePolicyByVendorId(vendorId, client);
    if (!policy.id) {
      throw new AppException(ErrorCode.PAYMENT_POLICY_REQUIRED, 'Nhà cung cấp cần thiết lập chính sách thanh toán trước khi công khai sản phẩm', HttpStatus.CONFLICT);
    }
  }

  /**
   * Vendor cập nhật chính sách thanh toán cửa hàng (tạo phiên bản mới bất biến).
   */
  async updateVendorPaymentPolicy(
    vendorUserId: string,
    dto: UpdateVendorPaymentPolicyDto,
  ): Promise<StoreSalesPaymentPolicyDto> {
    if (dto.fullPaymentRequired === false || dto.depositOnReceiptRequired === false) {
      throw new AppException(
        ErrorCode.MANDATORY_PAYMENT_MODE_REQUIRED,
        'FULL_PAYMENT và DEPOSIT_ON_RECEIPT là phương thức bắt buộc, không thể tắt',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    if (!isValidRateBps(dto.receiptDepositMinBps)) {
      throw new AppException(
        ErrorCode.INVALID_DEPOSIT_RATE,
        'Tỷ lệ đặt cọc tối thiểu phải nằm trong khoảng 1..9999 bps',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    if (dto.partialCreditEnabled) {
      if (!isValidRateBps(dto.partialMinUpfrontBps)) {
        throw new AppException(
          ErrorCode.INVALID_DEPOSIT_RATE,
          'Tỷ lệ trả trước tối thiểu cho PARTIAL_CREDIT phải nằm trong khoảng 1..9999 bps',
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }
      if (!isValidPositiveTerm(dto.partialMaxTermDays)) {
        throw new AppException(
          ErrorCode.INVALID_CREDIT_TERM,
          'Kỳ hạn tối đa cho PARTIAL_CREDIT phải lớn hơn 0 ngày',
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }
    }

    if (dto.fullCreditEnabled && !isValidPositiveTerm(dto.fullMaxTermDays)) {
      throw new AppException(
        ErrorCode.INVALID_CREDIT_TERM,
        'Kỳ hạn tối đa cho FULL_CREDIT phải lớn hơn 0 ngày',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    const vendor = await this.requireVendorProfile(vendorUserId);

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT "id" FROM "vendor_profiles" WHERE "id" = ${vendor.id}::uuid FOR UPDATE`;
      const current = await tx.salesPaymentPolicyVersion.findFirst({
        where: { vendorId: vendor.id, effectiveTo: null },
        orderBy: { versionNo: 'desc' },
      });

      const currentVersionNo = current?.versionNo ?? 0;
      if (dto.expectedVersion !== undefined && dto.expectedVersion !== currentVersionNo) {
        throw new AppException(
          ErrorCode.STALE_VERSION,
          'Chính sách thanh toán cửa hàng đã bị thay đổi đồng thời, vui lòng tải lại',
          HttpStatus.CONFLICT,
        );
      }

      const now = new Date();
      if (current) {
        await tx.salesPaymentPolicyVersion.update({
          where: { id: current.id },
          data: { effectiveTo: now },
        });
      }

      const created = await tx.salesPaymentPolicyVersion.create({
        data: {
          vendorId: vendor.id,
          versionNo: currentVersionNo + 1,
          receiptDepositMinBps: dto.receiptDepositMinBps,
          partialCreditEnabled: dto.partialCreditEnabled,
          partialMinUpfrontBps: dto.partialCreditEnabled ? dto.partialMinUpfrontBps! : null,
          partialMaxTermDays: dto.partialCreditEnabled ? dto.partialMaxTermDays! : null,
          fullCreditEnabled: dto.fullCreditEnabled,
          fullMaxTermDays: dto.fullCreditEnabled ? dto.fullMaxTermDays! : null,
          effectiveFrom: now,
          effectiveTo: null,
          createdByUserId: vendorUserId,
        },
      });

      await tx.debtAuditEvent.create({
        data: {
          actorUserId: vendorUserId,
          actorType: OrderActorType.VENDOR,
          action: 'SALES_PAYMENT_POLICY_UPDATED',
          objectType: 'SalesPaymentPolicyVersion',
          objectId: created.id,
          beforeData: current
            ? {
                id: current.id,
                versionNo: current.versionNo,
                receiptDepositMinBps: current.receiptDepositMinBps,
                partialCreditEnabled: current.partialCreditEnabled,
                fullCreditEnabled: current.fullCreditEnabled,
              }
            : { versionNo: 0 },
          afterData: {
            id: created.id,
            versionNo: created.versionNo,
            receiptDepositMinBps: created.receiptDepositMinBps,
            partialCreditEnabled: created.partialCreditEnabled,
            partialMinUpfrontBps: created.partialMinUpfrontBps,
            partialMaxTermDays: created.partialMaxTermDays,
            fullCreditEnabled: created.fullCreditEnabled,
            fullMaxTermDays: created.fullMaxTermDays,
          },
        },
      });

      return this.mapStorePolicy(vendor.id, created);
    });
  }

  /**
   * Vendor xem cấu hình thanh toán của một sản phẩm thuộc cửa hàng mình.
   */
  async getProductPaymentPolicy(vendorUserId: string, productId: string) {
    const vendor = await this.requireVendorProfile(vendorUserId);
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: { id: true, vendorId: true },
    });

    if (!product) {
      throw new AppException(
        ErrorCode.PRODUCT_NOT_FOUND,
        'Không tìm thấy sản phẩm',
        HttpStatus.NOT_FOUND,
      );
    }

    if (product.vendorId !== vendor.id) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Bạn không có quyền truy cập chính sách thanh toán của sản phẩm này',
        HttpStatus.FORBIDDEN,
      );
    }

    const [storePolicy, activeProductPolicy, resolved] = await Promise.all([
      this.getEffectiveStorePolicyByVendorId(vendor.id),
      this.prisma.productPaymentPolicyVersion.findFirst({
        where: { productId, effectiveTo: null },
        orderBy: { versionNo: 'desc' },
      }),
      this.resolveVendorOrderSalesPolicy(this.prisma, vendor.id, [productId]),
    ]);

    return {
      productId,
      vendorId: vendor.id,
      storePolicy,
      productPolicy: activeProductPolicy
        ? {
            id: activeProductPolicy.id,
            versionNo: activeProductPolicy.versionNo,
            inheritanceMode: activeProductPolicy.inheritanceMode,
            receiptDepositMinBps: activeProductPolicy.receiptDepositMinBps,
            partialCreditEnabled: activeProductPolicy.partialCreditEnabled,
            partialMinUpfrontBps: activeProductPolicy.partialMinUpfrontBps,
            partialMaxTermDays: activeProductPolicy.partialMaxTermDays,
            fullCreditEnabled: activeProductPolicy.fullCreditEnabled,
            fullMaxTermDays: activeProductPolicy.fullMaxTermDays,
            effectiveFrom: activeProductPolicy.effectiveFrom.toISOString(),
            effectiveTo: activeProductPolicy.effectiveTo
              ? activeProductPolicy.effectiveTo.toISOString()
              : null,
          }
        : {
            id: null,
            versionNo: 0,
            inheritanceMode: PaymentPolicyInheritanceMode.INHERIT,
            receiptDepositMinBps: null,
            partialCreditEnabled: null,
            partialMinUpfrontBps: null,
            partialMaxTermDays: null,
            fullCreditEnabled: null,
            fullMaxTermDays: null,
            effectiveFrom: null,
            effectiveTo: null,
          },
      effectivePolicy: resolved,
    };
  }

  /**
   * Vendor cập nhật chính sách thanh toán theo sản phẩm (chỉ được siết chặt hơn, không nới lỏng hơn chính sách cửa hàng).
   */
  async updateProductPaymentPolicy(
    vendorUserId: string,
    productId: string,
    dto: UpdateProductPaymentPolicyDto,
  ) {
    const vendor = await this.requireVendorProfile(vendorUserId);
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: { id: true, vendorId: true },
    });

    if (!product) {
      throw new AppException(
        ErrorCode.PRODUCT_NOT_FOUND,
        'Không tìm thấy sản phẩm',
        HttpStatus.NOT_FOUND,
      );
    }

    if (product.vendorId !== vendor.id) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Bạn không có quyền cập nhật chính sách thanh toán của sản phẩm này',
        HttpStatus.FORBIDDEN,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT "id" FROM "vendor_profiles" WHERE "id" = ${vendor.id}::uuid FOR UPDATE`;
      const storePolicy = await tx.salesPaymentPolicyVersion.findFirst({
        where: { vendorId: vendor.id, effectiveTo: null },
        orderBy: { versionNo: 'desc' },
      });

      if (!storePolicy) {
        throw new AppException(
          ErrorCode.PAYMENT_POLICY_REQUIRED,
          'Nhà cung cấp phải lưu chính sách thanh toán cửa hàng trước khi cấu hình theo sản phẩm',
          HttpStatus.CONFLICT,
        );
      }

      const current = await tx.productPaymentPolicyVersion.findFirst({
        where: { productId, effectiveTo: null },
        orderBy: { versionNo: 'desc' },
      });

      const currentVersionNo = current?.versionNo ?? 0;
      if (dto.expectedVersion !== undefined && dto.expectedVersion !== currentVersionNo) {
        throw new AppException(
          ErrorCode.STALE_VERSION,
          'Chính sách thanh toán sản phẩm đã bị thay đổi đồng thời, vui lòng tải lại',
          HttpStatus.CONFLICT,
        );
      }

      let dataToCreate: Omit<
        Prisma.ProductPaymentPolicyVersionUncheckedCreateInput,
        'productId' | 'vendorId' | 'versionNo' | 'effectiveFrom' | 'effectiveTo' | 'createdByUserId'
      >;

      if (dto.inheritanceMode === PaymentPolicyInheritanceMode.INHERIT) {
        dataToCreate = {
          inheritanceMode: PaymentPolicyInheritanceMode.INHERIT,
          receiptDepositMinBps: null,
          partialCreditEnabled: null,
          partialMinUpfrontBps: null,
          partialMaxTermDays: null,
          fullCreditEnabled: null,
          fullMaxTermDays: null,
        };
      } else {
        if (dto.fullPaymentRequired === false || dto.depositOnReceiptRequired === false) {
          throw new AppException(
            ErrorCode.INVALID_PRODUCT_PAYMENT_POLICY,
            'Không được tắt phương thức thanh toán bắt buộc ở cấp sản phẩm',
            HttpStatus.UNPROCESSABLE_ENTITY,
          );
        }

        if (dto.receiptDepositMinBps !== undefined && dto.receiptDepositMinBps !== null) {
          if (!isValidRateBps(dto.receiptDepositMinBps)) {
            throw new AppException(
              ErrorCode.INVALID_DEPOSIT_RATE,
              'Tỷ lệ đặt cọc tối thiểu phải nằm trong khoảng 1..9999 bps',
              HttpStatus.UNPROCESSABLE_ENTITY,
            );
          }
          if (dto.receiptDepositMinBps < storePolicy.receiptDepositMinBps) {
            throw new AppException(
              ErrorCode.INVALID_PRODUCT_PAYMENT_POLICY,
              'Tỷ lệ đặt cọc sản phẩm không được thấp hơn chính sách cửa hàng',
              HttpStatus.UNPROCESSABLE_ENTITY,
            );
          }
        }

        if (dto.partialCreditEnabled === true && !storePolicy.partialCreditEnabled) {
          throw new AppException(
            ErrorCode.INVALID_PRODUCT_PAYMENT_POLICY,
            'Không thể bật PARTIAL_CREDIT ở sản phẩm khi cửa hàng đang tắt',
            HttpStatus.UNPROCESSABLE_ENTITY,
          );
        }

        if (dto.partialMinUpfrontBps !== undefined && dto.partialMinUpfrontBps !== null) {
          if (!isValidRateBps(dto.partialMinUpfrontBps)) {
            throw new AppException(
              ErrorCode.INVALID_DEPOSIT_RATE,
              'Tỷ lệ trả trước tối thiểu PARTIAL_CREDIT phải nằm trong khoảng 1..9999 bps',
              HttpStatus.UNPROCESSABLE_ENTITY,
            );
          }
          if (
            storePolicy.partialMinUpfrontBps !== null &&
            dto.partialMinUpfrontBps < storePolicy.partialMinUpfrontBps
          ) {
            throw new AppException(
              ErrorCode.INVALID_PRODUCT_PAYMENT_POLICY,
              'Tỷ lệ trả trước PARTIAL_CREDIT của sản phẩm không được thấp hơn chính sách cửa hàng',
              HttpStatus.UNPROCESSABLE_ENTITY,
            );
          }
        }

        if (dto.partialMaxTermDays !== undefined && dto.partialMaxTermDays !== null) {
          if (!isValidPositiveTerm(dto.partialMaxTermDays)) {
            throw new AppException(
              ErrorCode.INVALID_CREDIT_TERM,
              'Kỳ hạn tối đa PARTIAL_CREDIT phải lớn hơn 0 ngày',
              HttpStatus.UNPROCESSABLE_ENTITY,
            );
          }
          if (
            storePolicy.partialMaxTermDays !== null &&
            dto.partialMaxTermDays > storePolicy.partialMaxTermDays
          ) {
            throw new AppException(
              ErrorCode.INVALID_PRODUCT_PAYMENT_POLICY,
              'Kỳ hạn tối đa PARTIAL_CREDIT của sản phẩm không được dài hơn chính sách cửa hàng',
              HttpStatus.UNPROCESSABLE_ENTITY,
            );
          }
        }

        if (dto.fullCreditEnabled === true && !storePolicy.fullCreditEnabled) {
          throw new AppException(
            ErrorCode.INVALID_PRODUCT_PAYMENT_POLICY,
            'Không thể bật FULL_CREDIT ở sản phẩm khi cửa hàng đang tắt',
            HttpStatus.UNPROCESSABLE_ENTITY,
          );
        }

        if (dto.fullMaxTermDays !== undefined && dto.fullMaxTermDays !== null) {
          if (!isValidPositiveTerm(dto.fullMaxTermDays)) {
            throw new AppException(
              ErrorCode.INVALID_CREDIT_TERM,
              'Kỳ hạn tối đa FULL_CREDIT phải lớn hơn 0 ngày',
              HttpStatus.UNPROCESSABLE_ENTITY,
            );
          }
          if (
            storePolicy.fullMaxTermDays !== null &&
            dto.fullMaxTermDays > storePolicy.fullMaxTermDays
          ) {
            throw new AppException(
              ErrorCode.INVALID_PRODUCT_PAYMENT_POLICY,
              'Kỳ hạn tối đa FULL_CREDIT của sản phẩm không được dài hơn chính sách cửa hàng',
              HttpStatus.UNPROCESSABLE_ENTITY,
            );
          }
        }

        dataToCreate = {
          inheritanceMode: PaymentPolicyInheritanceMode.OVERRIDE,
          receiptDepositMinBps: dto.receiptDepositMinBps ?? null,
          partialCreditEnabled: dto.partialCreditEnabled ?? null,
          partialMinUpfrontBps: dto.partialMinUpfrontBps ?? null,
          partialMaxTermDays: dto.partialMaxTermDays ?? null,
          fullCreditEnabled: dto.fullCreditEnabled ?? null,
          fullMaxTermDays: dto.fullMaxTermDays ?? null,
        };
      }

      const now = new Date();
      if (current) {
        await tx.productPaymentPolicyVersion.update({
          where: { id: current.id },
          data: { effectiveTo: now },
        });
      }

      const created = await tx.productPaymentPolicyVersion.create({
        data: {
          productId,
          vendorId: vendor.id,
          versionNo: currentVersionNo + 1,
          ...dataToCreate,
          effectiveFrom: now,
          effectiveTo: null,
          createdByUserId: vendorUserId,
        },
      });

      await tx.debtAuditEvent.create({
        data: {
          actorUserId: vendorUserId,
          actorType: OrderActorType.VENDOR,
          action: 'PRODUCT_PAYMENT_POLICY_UPDATED',
          objectType: 'ProductPaymentPolicyVersion',
          objectId: created.id,
          beforeData: current
            ? { id: current.id, versionNo: current.versionNo, inheritanceMode: current.inheritanceMode }
            : { versionNo: 0 },
          afterData: {
            id: created.id,
            productId,
            versionNo: created.versionNo,
            inheritanceMode: created.inheritanceMode,
          },
        },
      });
    });

    return this.getProductPaymentPolicy(vendorUserId, productId);
  }

  /**
   * API công khai trả về các phương thức thanh toán hỗ trợ cho sản phẩm trên trang chi tiết.
   */
  async getPublicProductPaymentPolicy(productId: string) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: { id: true, vendorId: true },
    });

    if (!product) {
      throw new AppException(
        ErrorCode.PRODUCT_NOT_FOUND,
        'Không tìm thấy sản phẩm',
        HttpStatus.NOT_FOUND,
      );
    }

    const resolved = await this.resolveVendorOrderSalesPolicy(this.prisma, product.vendorId, [
      productId,
    ]);

    return {
      supportedModes: resolved.supportedModes,
      receiptDepositMinBps: resolved.effectiveReceiptMinBps,
      partialMinUpfrontBps: resolved.effectivePartialMinUpfrontBps,
      partialMaxTermDays: resolved.effectivePartialMaxTermDays,
      fullMaxTermDays: resolved.effectiveFullMaxTermDays,
      requiresCreditApproval: true,
    };
  }

  /**
   * Tổng hợp chính sách bán hàng hiệu lực cho một nhóm sản phẩm của cùng một VendorOrder
   * bằng phép giao (intersection) các phương thức và siết chặt ngưỡng đặt cọc / kỳ hạn.
   */
  async resolveVendorOrderSalesPolicy(
    tx: PrismaTransactionClient | PrismaService,
    vendorId: string,
    productIds: string[],
  ): Promise<ResolvedVendorOrderSalesPolicy> {
    const storePolicy = await this.getEffectiveStorePolicyByVendorId(vendorId, tx);
    const uniqueProductIds = [...new Set(productIds)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    const productOverrides =
      uniqueProductIds.length > 0
        ? await tx.productPaymentPolicyVersion.findMany({
            where: {
              vendorId,
              productId: { in: uniqueProductIds },
              effectiveTo: null,
            },
          })
        : [];

    const overrideByProductId = new Map(productOverrides.map((p) => [p.productId, p]));

    let effectiveReceiptMinBps = storePolicy.receiptDepositMinBps;
    let partialAllowedAll = storePolicy.partialCreditEnabled;
    let effectivePartialMinUpfrontBps: number | null = storePolicy.partialCreditEnabled
      ? storePolicy.partialMinUpfrontBps
      : null;
    let effectivePartialMaxTermDays: number | null = storePolicy.partialCreditEnabled
      ? storePolicy.partialMaxTermDays
      : null;
    let fullAllowedAll = storePolicy.fullCreditEnabled;
    let effectiveFullMaxTermDays: number | null = storePolicy.fullCreditEnabled
      ? storePolicy.fullMaxTermDays
      : null;

    const productPolicyRefs: ProductPaymentPolicyRef[] = [];

    for (const productId of uniqueProductIds) {
      const override = overrideByProductId.get(productId);
      if (!override || override.inheritanceMode === PaymentPolicyInheritanceMode.INHERIT) {
        productPolicyRefs.push({
          productId,
          policyVersionId: override?.id ?? null,
          versionNo: override?.versionNo ?? 0,
          inheritanceMode: PaymentPolicyInheritanceMode.INHERIT,
        });
        continue;
      }

      productPolicyRefs.push({
        productId,
        policyVersionId: override.id,
        versionNo: override.versionNo,
        inheritanceMode: PaymentPolicyInheritanceMode.OVERRIDE,
      });

      if (override.receiptDepositMinBps !== null) {
        effectiveReceiptMinBps = Math.max(effectiveReceiptMinBps, override.receiptDepositMinBps);
      }

      const productPartialEnabled =
        storePolicy.partialCreditEnabled &&
        (override.partialCreditEnabled ?? storePolicy.partialCreditEnabled);

      if (!productPartialEnabled) {
        partialAllowedAll = false;
      } else if (partialAllowedAll) {
        if (override.partialMinUpfrontBps !== null) {
          effectivePartialMinUpfrontBps = Math.max(
            effectivePartialMinUpfrontBps ?? 1,
            override.partialMinUpfrontBps,
          );
        }
        effectivePartialMaxTermDays = minNullable(
          effectivePartialMaxTermDays,
          override.partialMaxTermDays,
        );
      }

      const productFullEnabled =
        storePolicy.fullCreditEnabled &&
        (override.fullCreditEnabled ?? storePolicy.fullCreditEnabled);

      if (!productFullEnabled) {
        fullAllowedAll = false;
      } else if (fullAllowedAll) {
        effectiveFullMaxTermDays = minNullable(effectiveFullMaxTermDays, override.fullMaxTermDays);
      }
    }

    const supportedModes: DebtPaymentMode[] = [
      DebtPaymentMode.FULL_PAYMENT,
      DebtPaymentMode.DEPOSIT_ON_RECEIPT,
    ];
    if (partialAllowedAll) {
      supportedModes.push(DebtPaymentMode.PARTIAL_CREDIT);
    } else {
      effectivePartialMinUpfrontBps = null;
      effectivePartialMaxTermDays = null;
    }

    if (fullAllowedAll) {
      supportedModes.push(DebtPaymentMode.FULL_CREDIT);
    } else {
      effectiveFullMaxTermDays = null;
    }

    const fingerprintPayload = {
      vendorId,
      storePolicyVersionId: storePolicy.id,
      storePolicyVersionNo: storePolicy.versionNo,
      supportedModes,
      effectiveReceiptMinBps,
      effectivePartialMinUpfrontBps,
      effectivePartialMaxTermDays,
      effectiveFullMaxTermDays,
      productPolicyRefs,
    };

    const policyFingerprint = createHash('sha256')
      .update(JSON.stringify(fingerprintPayload))
      .digest('hex');

    return {
      vendorId,
      storePolicyVersionId: storePolicy.id,
      storePolicyVersionNo: storePolicy.versionNo,
      supportedModes,
      effectiveReceiptMinBps,
      effectivePartialMinUpfrontBps,
      effectivePartialMaxTermDays,
      effectiveFullMaxTermDays,
      productPolicyRefs,
      policyFingerprint,
    };
  }

  /**
   * Admin xem danh sách chính sách bán hàng đang hiệu lực của các nhà cung cấp (chỉ đọc).
   */
  async listAdminVendorPaymentPolicies(query: AdminVendorPaymentPolicyQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where: Prisma.SalesPaymentPolicyVersionWhereInput = {
      effectiveTo: null,
      ...(query.vendorId ? { vendorId: query.vendorId } : {}),
    };

    const [total, items] = await Promise.all([
      this.prisma.salesPaymentPolicyVersion.count({ where }),
      this.prisma.salesPaymentPolicyVersion.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        include: {
          vendor: {
            select: {
              id: true,
              userId: true,
              displayName: true,
            },
          },
        },
      }),
    ]);

    return {
      items: items.map((row) => ({
        ...this.mapStorePolicy(row.vendorId, row),
        vendor: row.vendor,
      })),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }
}
