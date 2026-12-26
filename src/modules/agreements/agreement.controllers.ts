import { Controller, Get, Param, Post, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { UserRole } from '../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { AgreementService } from './agreement.service.js';

const MOVED = 'Đã ngừng: ký bằng ảnh. Dùng POST /signing/documents/:id/sessions';

@ApiTags('Thỏa thuận dành cho nhà cung cấp')
@ApiBearerAuth()
@Roles(UserRole.VENDOR)
@Controller('vendor')
export class VendorAgreementController {
  constructor(private readonly service: AgreementService) {}
  @Get('agreements') @ApiOperation({ summary: 'Liệt kê các thỏa thuận của nhà cung cấp' })
  list(@CurrentUser() user: AuthenticatedUser) { return this.service.listForVendor(user.id); }
  @Get('agreements/:agreementId') @ApiOperation({ summary: 'Xem thông tin và trạng thái ký thỏa thuận' })
  detail(@CurrentUser() user: AuthenticatedUser, @Param('agreementId') id: string) { return this.service.detailForVendor(user.id, id); }
  @Get('agreements/:agreementId/document') @ApiOperation({ summary: 'Tải xuống bản PDF của thỏa thuận' })
  async document(@CurrentUser() user: AuthenticatedUser, @Param('agreementId') id: string) { const file = await this.service.document(user, id); return new StreamableFile(file.data, { type: 'application/pdf', disposition: `attachment; filename="${file.fileName}"` }); }
  @Post('agreements/:agreementId/signing-sessions') @ApiOperation({ summary: MOVED, deprecated: true })
  session(): never { return this.service.rejectImageSigning(); }
  @Post('signing-sessions/:sessionId/complete') @ApiOperation({ summary: MOVED, deprecated: true })
  complete(): never { return this.service.rejectImageSigning(); }
  @Get('agreements/:agreementId/audit-trail') @ApiOperation({ summary: 'Xem lịch sử kiểm toán được phép hiển thị cho nhà cung cấp' })
  audit(@CurrentUser() user: AuthenticatedUser, @Param('agreementId') id: string) { return this.service.auditForVendor(user.id, id); }
}

@ApiTags('Quản trị - Thỏa thuận nhà cung cấp')
@ApiBearerAuth()
@Roles(UserRole.ADMIN)
@Controller('admin')
export class AdminAgreementController {
  constructor(private readonly service: AgreementService) {}
  @Get('vendor-agreements/:agreementId') @ApiOperation({ summary: 'Xem chi tiết và tiến độ ký thỏa thuận' })
  detail(@Param('agreementId') id: string) { return this.service.detailForAdmin(id); }
  @Get('vendor-agreements/:agreementId/document') @ApiOperation({ summary: 'Tải xuống bản PDF thỏa thuận để kiểm tra' })
  async document(@CurrentUser() user: AuthenticatedUser, @Param('agreementId') id: string) { const file = await this.service.document(user, id); return new StreamableFile(file.data, { type: 'application/pdf', disposition: `attachment; filename="${file.fileName}"` }); }
  @Post('vendor-agreements/:agreementId/signing-sessions') @ApiOperation({ summary: MOVED, deprecated: true })
  session(): never { return this.service.rejectImageSigning(); }
  @Post('signing-sessions/:sessionId/complete') @ApiOperation({ summary: MOVED, deprecated: true })
  complete(): never { return this.service.rejectImageSigning(); }
}
