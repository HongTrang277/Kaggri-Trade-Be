import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import {
  ApiDataResponse,
  ApiErrorResponse,
} from '../../common/swagger/api-response.decorators.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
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
}
