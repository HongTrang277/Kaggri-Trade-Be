import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, Req, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-code.js';
import { UserRole } from '../../generated/prisma/enums.js';
import { derToPem } from '../../signing-core/certificates.js';
import { detectAllowedFile } from '../../storage/file-validation.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { DocumentSigningService } from './document-signing.service.js';
import { CompleteDocumentSigningDto, EnrolCertificateDto, RevokeCertificateDto, SigningDocumentQueryDto } from './dto/signing.dto.js';
import { SigningCertificateService } from './signing-certificate.service.js';
import { SigningServiceClient } from './signing-service.client.js';
import type { RequestEvidence } from './signing.types.js';

const MAX_VERIFY_BYTES = 10 * 1024 * 1024;
/** These calls check a password, so they are limited like the login endpoint. */
const PASSWORD_LIMIT = { default: { limit: 10, ttl: 60_000 } };

const evidence = (request: Request & { requestId?: string }): RequestEvidence => ({
  ...(request.requestId ? { requestId: request.requestId } : {}),
  ...(request.ip ? { ipAddress: request.ip } : {}),
  ...(request.get('user-agent') ? { userAgent: request.get('user-agent')! } : {}),
});
const pdf = (file: { data: Buffer; fileName: string }): StreamableFile =>
  new StreamableFile(file.data, { type: 'application/pdf', disposition: `attachment; filename="${file.fileName}"` });

@ApiTags('Ký số tài liệu')
@ApiBearerAuth()
@Roles(UserRole.VENDOR, UserRole.ADMIN)
@Controller('signing')
export class SigningController {
  constructor(
    private readonly documents: DocumentSigningService,
    private readonly certificates: SigningCertificateService,
    private readonly client: SigningServiceClient,
  ) {}

  @Get('documents') @ApiOperation({ summary: 'Danh sách tài liệu ký số (nhà cung cấp chỉ thấy tài liệu của mình)' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: SigningDocumentQueryDto) { return this.documents.list(user, query); }

  @Get('documents/:id') @ApiOperation({ summary: 'Chi tiết tài liệu và các chữ ký' })
  detail(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) { return this.documents.detail(user, id); }

  @Get('documents/:id/file') @ApiOperation({ summary: 'Tải bản PDF mới nhất' })
  async file(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) { return pdf(await this.documents.file(user, id)); }

  @Get('documents/:id/verification') @ApiOperation({ summary: 'Xác minh các chữ ký trong bản đang lưu' })
  verification(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) { return this.documents.verification(user, id); }

  @Post('documents/:id/sessions') @ApiOperation({ summary: 'Tạo phiên ký một lần và dữ liệu cần ký' })
  session(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Req() request: Request) {
    return this.documents.createSession(user, id, evidence(request));
  }

  @Get('sessions/:id/file') @ApiOperation({ summary: 'Tải đúng tệp sắp ký để người ký tự tính lại giá trị băm' })
  async sessionFile(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) { return pdf(await this.documents.sessionFile(user, id)); }

  @Post('sessions/:id/complete') @HttpCode(HttpStatus.OK) @Throttle(PASSWORD_LIMIT) @ApiOperation({ summary: 'Hoàn tất chữ ký: hệ thống nhúng chữ ký, xác minh lại rồi mới lưu' })
  complete(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CompleteDocumentSigningDto, @Req() request: Request) {
    return this.documents.complete(user, id, dto, evidence(request));
  }

  @Get('certificate') @Roles(UserRole.VENDOR) @ApiOperation({ summary: 'Chữ ký số hiện tại của nhà cung cấp' })
  certificate(@CurrentUser() user: AuthenticatedUser) { return this.certificates.current(user); }

  @Post('certificate') @Roles(UserRole.VENDOR) @Throttle(PASSWORD_LIMIT) @ApiOperation({ summary: 'Đăng ký chữ ký số; chứng thư cũ (nếu có) bị thu hồi' })
  enrol(@CurrentUser() user: AuthenticatedUser, @Body() dto: EnrolCertificateDto) { return this.certificates.enrol(user, dto); }

  @Post('certificate/revoke') @Roles(UserRole.VENDOR) @HttpCode(HttpStatus.OK) @Throttle(PASSWORD_LIMIT) @ApiOperation({ summary: 'Thu hồi chữ ký số (mất máy, quên PIN)' })
  revoke(@CurrentUser() user: AuthenticatedUser, @Body() dto: RevokeCertificateDto) { return this.certificates.revoke(user, dto); }

  @Post('verify') @HttpCode(HttpStatus.OK) @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_VERIFY_BYTES, files: 1 } })) @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiOperation({ summary: 'Kiểm tra chữ ký của một tệp PDF bất kỳ (tối đa 10 MB). Tệp không được lưu lại.' })
  verify(@UploadedFile() file: Express.Multer.File | undefined) {
    if (!file?.buffer?.length || detectAllowedFile(file.buffer)?.mimeType !== 'application/pdf') {
      throw new AppException(ErrorCode.DOCUMENT_UPLOAD_INVALID, 'Vui lòng chọn một tệp PDF', HttpStatus.BAD_REQUEST);
    }
    return this.documents.verifyUpload(file.buffer);
  }

  @Get('ca-certificate') @ApiOperation({ summary: 'Tải chứng thư CA thử nghiệm để kiểm tra bằng phần mềm khác' })
  async caCertificate() {
    return new StreamableFile(Buffer.from(derToPem(await this.client.trustedRoot(), 'CERTIFICATE')), { type: 'application/x-pem-file', disposition: 'attachment; filename="kaggri-demo-ca.pem"' });
  }

  @Get('revocation-list') @ApiOperation({ summary: 'Tải danh sách chứng thư đã thu hồi (CRL)' })
  async revocationList() {
    return new StreamableFile(await this.client.revocationList(), { type: 'application/pkix-crl', disposition: 'attachment; filename="kaggri-demo-ca.crl"' });
  }
}
