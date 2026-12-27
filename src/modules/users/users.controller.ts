import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import {
  ApiDataResponse,
  ApiErrorResponse,
} from '../../common/swagger/api-response.decorators.js';
import { UserRole } from '../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import {
  BuyerDocumentResponseDto,
  UploadBuyerDocumentDto,
} from './dto/buyer-document.dto.js';
import { UpdateProfileDto } from './dto/update-profile.dto.js';
import { UserProfileResponseDto } from './dto/user-profile-response.dto.js';
import { UsersService } from './users.service.js';

@ApiTags('Quản lý người dùng')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('me')
  @ApiOperation({ summary: 'Lấy hồ sơ của người dùng đang đăng nhập' })
  @ApiDataResponse(UserProfileResponseDto, 200, 'Hồ sơ người dùng hiện tại')
  @ApiErrorResponse(401, 'Thiếu access token hoặc token không hợp lệ')
  getMe(@CurrentUser() user: AuthenticatedUser) {
    return this.usersService.getMyProfile(user.id);
  }

  @Patch('me')
  @ApiOperation({ summary: 'Cập nhật các trường được phép trong hồ sơ cá nhân' })
  @ApiDataResponse(UserProfileResponseDto, 200, 'Hồ sơ người dùng sau khi cập nhật')
  @ApiErrorResponse(400, 'Trường dữ liệu không hợp lệ hoặc không được phép thay đổi')
  @ApiErrorResponse(403, 'Loại người dùng hiện tại không được phép cập nhật trường này')
  updateMe(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateProfileDto) {
    return this.usersService.updateMyProfile(user.id, dto);
  }

  @Get('me/buyer-documents')
  @Roles(UserRole.BUYER)
  @ApiOperation({ summary: 'Danh sách chứng từ pháp lý KYC của người mua' })
  @ApiDataResponse(BuyerDocumentResponseDto, 200, 'Danh sách chứng từ pháp lý')
  listBuyerDocuments(@CurrentUser() user: AuthenticatedUser) {
    return this.usersService.listBuyerDocuments(user.id);
  }

  @Post('me/buyer-documents')
  @Roles(UserRole.BUYER)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'documentType'],
      properties: {
        file: { type: 'string', format: 'binary' },
        documentType: { type: 'string' },
        issuedAt: { type: 'string', format: 'date' },
        expiresAt: { type: 'string', format: 'date' },
      },
    },
  })
  @ApiOperation({ summary: 'Tải lên chứng từ pháp lý KYC (PDF, PNG, JPEG tối đa 10MB)' })
  uploadBuyerDocument(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UploadBuyerDocumentDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.usersService.uploadBuyerDocument(user.id, dto, file);
  }

  @Get('me/buyer-documents/:documentId/download')
  @Roles(UserRole.BUYER)
  @ApiOperation({ summary: 'Tải xuống chứng từ pháp lý KYC của người mua' })
  async downloadBuyerDocument(
    @CurrentUser() user: AuthenticatedUser,
    @Param('documentId') documentId: string,
  ) {
    const file = await this.usersService.downloadBuyerDocument(user.id, documentId);
    return new StreamableFile(file.data, {
      type: file.mimeType,
      disposition: `attachment; filename="${file.fileName.replace(/["\r\n]/g, '_')}"`,
    });
  }

  @Delete('me/buyer-documents/:documentId')
  @Roles(UserRole.BUYER)
  @ApiOperation({ summary: 'Xóa chứng từ pháp lý KYC chưa xác minh' })
  deleteBuyerDocument(
    @CurrentUser() user: AuthenticatedUser,
    @Param('documentId') documentId: string,
  ) {
    return this.usersService.deleteBuyerDocument(user.id, documentId);
  }

  @Post('me/buyer-kyc/submit')
  @Roles(UserRole.BUYER)
  @ApiOperation({ summary: 'Gửi hồ sơ pháp lý người mua để xét duyệt KYC' })
  submitBuyerKyc(@CurrentUser() user: AuthenticatedUser) {
    return this.usersService.submitBuyerKyc(user.id);
  }
}
