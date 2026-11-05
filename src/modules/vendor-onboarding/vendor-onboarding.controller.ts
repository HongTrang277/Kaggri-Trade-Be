import { Controller, Delete, Get, Param, Patch, Post, Body, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { UserRole } from '../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { UpsertVendorApplicationDto } from './dto/upsert-application.dto.js';
import { UploadVendorDocumentDto } from './dto/upload-document.dto.js';
import { VendorOnboardingService } from './vendor-onboarding.service.js';

@ApiTags('Tiếp nhận nhà cung cấp')
@ApiBearerAuth()
@Roles(UserRole.VENDOR)
@Controller('vendor/onboarding')
export class VendorOnboardingController {
  constructor(private readonly service: VendorOnboardingService) {}

  @Get() @ApiOperation({ summary: 'Xem tiến độ tiếp nhận và các tài liệu bắt buộc' })
  get(@CurrentUser() user: AuthenticatedUser) { return this.service.getProgress(user.id); }

  @Patch() @ApiOperation({ summary: 'Tạo hoặc cập nhật hồ sơ tiếp nhận đang được phép chỉnh sửa' })
  upsert(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpsertVendorApplicationDto) { return this.service.upsert(user.id, dto); }

  @Post('documents')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file', 'documentType'], properties: { file: { type: 'string', format: 'binary' }, documentType: { type: 'string' }, issuedAt: { type: 'string', format: 'date' }, expiresAt: { type: 'string', format: 'date' } } } })
  @ApiOperation({ summary: 'Tải lên tài liệu xác minh riêng tư dạng PDF, PNG hoặc JPEG' })
  upload(@CurrentUser() user: AuthenticatedUser, @Body() dto: UploadVendorDocumentDto, @UploadedFile() file?: Express.Multer.File) { return this.service.uploadDocument(user.id, dto, file); }

  @Get('documents')
  @ApiOperation({ summary: 'Liệt kê tài liệu của hồ sơ tiếp nhận hiện tại' })
  list(@CurrentUser() user: AuthenticatedUser) { return this.service.listDocuments(user.id); }

  @Get('documents/:documentId/download')
  @ApiOperation({ summary: 'Tải xuống tài liệu xác minh thuộc sở hữu của nhà cung cấp' })
  async download(@CurrentUser() user: AuthenticatedUser, @Param('documentId') documentId: string) {
    const file = await this.service.downloadDocument(user.id, documentId);
    return new StreamableFile(file.data, { type: file.mimeType, disposition: `attachment; filename="${file.fileName.replace(/["\r\n]/g, '_')}"` });
  }

  @Delete('documents/:documentId')
  @ApiOperation({ summary: 'Xóa tài liệu khi hồ sơ vẫn được phép chỉnh sửa' })
  remove(@CurrentUser() user: AuthenticatedUser, @Param('documentId') documentId: string) { return this.service.deleteDocument(user.id, documentId); }

  @Post('submit') @ApiOperation({ summary: 'Kiểm tra và gửi hồ sơ cho Quản trị viên xét duyệt' })
  submit(@CurrentUser() user: AuthenticatedUser) { return this.service.submit(user.id); }

  @Get('history')
  @ApiOperation({ summary: 'Xem lịch sử xét duyệt hồ sơ của nhà cung cấp' })
  history(@CurrentUser() user: AuthenticatedUser) { return this.service.history(user.id); }
}
