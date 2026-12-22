import { Controller, Get, Header, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { UserRole } from '../../generated/prisma/enums.js';
import { DemandForecastService } from './demand-forecast.service.js';
import {
  DemandDetailQueryDto,
  MarketDemandQueryDto,
  VendorDemandQueryDto,
} from './dto/demand-forecast.dto.js';

@ApiTags('AI-01 · Dự báo nhu cầu riêng (Vendor)')
@ApiBearerAuth()
@Roles(UserRole.VENDOR)
@Controller('vendor/demand')
export class VendorDemandController {
  constructor(private readonly service: DemandForecastService) {}

  @Get('filters')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Bộ lọc mặt hàng, SKU và vùng phục vụ thuộc riêng cửa hàng Vendor' })
  filters(@CurrentUser() user: AuthenticatedUser) {
    return this.service.getVendorFilters(user.id);
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Danh sách dự báo nhu cầu riêng của cửa hàng (phân trang, không lộ Vendor khác)' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: VendorDemandQueryDto) {
    return this.service.listVendorDemand(user.id, query);
  }

  @Get('items/:catalogItemCode')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Chi tiết lịch sử 12 tuần, dự báo 4 tuần, cam kết, đối chiếu tồn và tham khảo thị trường riêng của Vendor' })
  detail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('catalogItemCode') catalogItemCode: string,
    @Query() query: DemandDetailQueryDto,
  ) {
    return this.service.getVendorItemDetail(user.id, catalogItemCode, query);
  }
}

@ApiTags('AI-01 · Dự báo nhu cầu thị trường toàn sàn')
@ApiBearerAuth()
@Roles(UserRole.BUYER, UserRole.VENDOR, UserRole.ADMIN)
@Controller('market/demand')
export class MarketDemandController {
  constructor(private readonly service: DemandForecastService) {}

  @Get('filters')
  @ApiOperation({ summary: 'Bộ lọc nhóm, loại, mặt hàng, vùng giao và trạng thái thị trường' })
  filters(@CurrentUser() user: AuthenticatedUser) {
    return this.service.getMarketFilters(user.role);
  }

  @Get()
  @ApiOperation({ summary: 'Danh sách dự báo nhu cầu thị trường toàn sàn (áp ngưỡng 3 Vendor phía server)' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: MarketDemandQueryDto) {
    return this.service.listMarketDemand(user.id, user.role, query);
  }

  @Get('items/:catalogItemCode')
  @ApiOperation({ summary: 'Chi tiết lịch sử 12 tuần và dự báo 4 tuần thị trường toàn sàn theo mã mặt hàng' })
  detail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('catalogItemCode') catalogItemCode: string,
    @Query() query: DemandDetailQueryDto,
  ) {
    return this.service.getMarketItemDetail(user.role, catalogItemCode, query);
  }
}

@ApiTags('AI-01 · Quản trị phiên dự báo và chỉ số mô hình (Admin)')
@ApiBearerAuth()
@Roles(UserRole.ADMIN)
@Controller('admin/forecasts/demand')
export class AdminDemandForecastController {
  constructor(private readonly service: DemandForecastService) {}

  @Get('runs')
  @ApiOperation({ summary: 'Danh sách các phiên huấn luyện/công bố AI-01' })
  runs() {
    return this.service.adminListRuns();
  }

  @Get('runs/:id/metrics')
  @ApiOperation({ summary: 'Chỉ số đánh giá, đối chiếu baseline và độ phủ theo phạm vi/tầm của một phiên' })
  metrics(@Param('id') id: string) {
    return this.service.adminGetRunMetrics(id);
  }

  @Get('vendors/:vendorId/items/:catalogItemCode')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Chẩn đoán chi tiết nhu cầu riêng của một Vendor (ghi nhật ký truy cập Admin)' })
  vendorDiagnostic(
    @CurrentUser() user: AuthenticatedUser,
    @Param('vendorId') vendorId: string,
    @Param('catalogItemCode') catalogItemCode: string,
    @Query() query: DemandDetailQueryDto,
  ) {
    return this.service.adminGetVendorItemDiagnostic(user.id, vendorId, catalogItemCode, query);
  }
}
