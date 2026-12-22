import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { Roles } from '../../../common/decorators/roles.decorator.js';
import { PrismaService } from '../../../database/prisma.service.js';
import { UserRole } from '../../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../../auth/auth.types.js';

@ApiTags('Tổng quan giao dịch')
@ApiBearerAuth()
@Controller('overview')
export class OverviewController {
  constructor(private readonly db: PrismaService) {}

  @Roles(UserRole.ADMIN, UserRole.VENDOR)
  @Get()
  async overview(@CurrentUser() user: AuthenticatedUser) {
    const vendor = user.role === UserRole.VENDOR ? { userId: user.id } : undefined;
    const scope = vendor ? { vendor } : {};
    const [orders, processing, debts, recent, stock, pending, payments, refunds] = await this.db.$transaction([
      this.db.vendorOrder.count({where:scope}),
      this.db.vendorOrder.count({where:{...scope,status:{in:['PAID','FINANCIAL_AUTHORIZED','AWAITING_CONFIRMATION','PREPARING','READY_TO_SHIP']}}}),
      this.db.receivable.aggregate({
        where: vendor ? { creditorVendor: vendor } : {},
        _sum: { outstandingAmountVnd: true, paidAmountVnd: true },
      }),
      this.db.vendorOrder.findMany({
        where: scope, orderBy: { createdAt: 'desc' }, take: 8,
        select: { orderNumber: true, status: true, totalVnd: true, createdAt: true, vendor: { select: { displayName: true } } },
      }),
      this.db.product.findMany({
        where: { ...scope, visibility: 'ACTIVE', publishedRevisionId: { not: null } },
        select: { inventory: true, publishedRevision: { select: { minimumOrderQuantity: true } } },
      }),
      this.db.productRevision.count({ where: { status: 'PENDING_REVIEW', product: scope } }),
      this.db.paymentAllocation.aggregate({ where: { vendorOrder: scope }, _sum: { totalAllocatedVnd: true } }),
      this.db.paymentRefundAllocation.aggregate({
        where: { vendorOrder: scope, refund: { status: 'SUCCEEDED' } }, _sum: { amountVnd: true },
      }),
    ]);
    return {
      orders, waiting:processing,
      outstanding: Number(debts._sum.outstandingAmountVnd),
      collected: Number(debts._sum.paidAmountVnd),
      allocated: Number(payments._sum.totalAllocatedVnd),
      refunded: Number(refunds._sum.amountVnd),
      lowStock: stock.filter(p => Number(p.inventory?.onHandQuantity ?? 0) - Number(p.inventory?.reservedQuantity ?? 0)
        < Number(p.publishedRevision?.minimumOrderQuantity)).length,
      pending,
      recent: recent.map(row => ({...row, totalVnd: Number(row.totalVnd)})),
    };
  }
}
