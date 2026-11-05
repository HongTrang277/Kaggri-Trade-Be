import { Body, Controller, Get, Param, Post, Query, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { UserRole } from '../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { AdminVendorReviewService } from './admin-vendor-review.service.js';
import { ApplicationDecisionDto } from './dto/application-decision.dto.js';
import { ReviewQueryDto } from './dto/review-query.dto.js';

@ApiTags('Quản trị - Xét duyệt nhà cung cấp')
@ApiBearerAuth()
@Roles(UserRole.ADMIN)
@Controller('admin/vendor-applications')
export class AdminVendorReviewController {
  constructor(private readonly service: AdminVendorReviewService) {}
  @Get() @ApiOperation({ summary: 'Liệt kê, tìm kiếm và lọc hồ sơ nhà cung cấp' })
  list(@Query() query: ReviewQueryDto) { return this.service.list(query); }
  @Get(':applicationId') @ApiOperation({ summary: 'Xem chi tiết hồ sơ nhà cung cấp' })
  detail(@Param('applicationId') id: string) { return this.service.detail(id); }
  @Get(':applicationId/documents/:documentId/download')
  @ApiOperation({ summary: 'Tải tài liệu xác minh để xét duyệt' })
  async download(@Param('applicationId') appId: string, @Param('documentId') documentId: string) { const file = await this.service.downloadDocument(appId, documentId); return new StreamableFile(file.data, { type: file.mimeType, disposition: `attachment; filename="${file.fileName.replace(/["\r\n]/g, '_')}"` }); }
  @Post(':applicationId/decision') @ApiOperation({ summary: 'Phê duyệt, từ chối hoặc yêu cầu nhà cung cấp bổ sung thông tin' })
  decide(@CurrentUser() admin: AuthenticatedUser, @Param('applicationId') id: string, @Body() dto: ApplicationDecisionDto) { return this.service.decide(id, admin.id, dto); }
}
