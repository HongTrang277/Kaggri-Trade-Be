import { Body, Controller, Get, Param, Post, Req, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { AgreementSignerRole, UserRole } from '../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { AgreementService } from './agreement.service.js';
import type { RequestEvidence } from './agreement.types.js';
import { CompleteSigningDto } from './dto/complete-signing.dto.js';

const evidence = (request: Request & { requestId?: string }): RequestEvidence => ({
  ...(request.requestId ? { requestId: request.requestId } : {}),
  ...(request.ip ? { ipAddress: request.ip } : {}),
  ...(request.get('user-agent') ? { userAgent: request.get('user-agent')! } : {}),
});

const signatureBody = { schema: { type: 'object', required: ['file', 'method', 'expectedDocumentHash', 'consent'], properties: { file: { type: 'string', format: 'binary' }, method: { type: 'string', enum: ['DRAWN', 'UPLOADED'] }, expectedDocumentHash: { type: 'string' }, consent: { type: 'boolean' } } } };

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
  @Post('agreements/:agreementId/signing-sessions')
  @ApiOperation({ summary: 'Tạo phiên ký một lần gắn với đúng phiên bản thỏa thuận' })
  session(@CurrentUser() user: AuthenticatedUser, @Param('agreementId') id: string, @Req() req: Request & { requestId?: string }) { return this.service.createSigningSession(user, id, AgreementSignerRole.VENDOR, evidence(req)); }
  @Post('signing-sessions/:sessionId/complete') @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 2 * 1024 * 1024 } })) @ApiConsumes('multipart/form-data') @ApiBody(signatureBody) @ApiOperation({ summary: 'Xác nhận đồng ý và hoàn tất chữ ký của nhà cung cấp' })
  complete(@CurrentUser() user: AuthenticatedUser, @Param('sessionId') id: string, @Body() dto: CompleteSigningDto, @UploadedFile() file: Express.Multer.File | undefined, @Req() req: Request & { requestId?: string }) { return this.service.completeSigning(user, id, dto, file, AgreementSignerRole.VENDOR, evidence(req)); }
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
  @Post('vendor-agreements/:agreementId/signing-sessions')
  @ApiOperation({ summary: 'Tạo phiên ký một lần cho đại diện Kaggri' })
  session(@CurrentUser() user: AuthenticatedUser, @Param('agreementId') id: string, @Req() req: Request & { requestId?: string }) { return this.service.createSigningSession(user, id, AgreementSignerRole.PLATFORM, evidence(req)); }
  @Post('signing-sessions/:sessionId/complete') @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 2 * 1024 * 1024 } })) @ApiConsumes('multipart/form-data') @ApiBody(signatureBody) @ApiOperation({ summary: 'Xác nhận và hoàn tất chữ ký của đại diện Kaggri' })
  complete(@CurrentUser() user: AuthenticatedUser, @Param('sessionId') id: string, @Body() dto: CompleteSigningDto, @UploadedFile() file: Express.Multer.File | undefined, @Req() req: Request & { requestId?: string }) { return this.service.completeSigning(user, id, dto, file, AgreementSignerRole.PLATFORM, evidence(req)); }
}
