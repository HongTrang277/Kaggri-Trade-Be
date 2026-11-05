import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import {
  ApiDataResponse,
  ApiErrorResponse,
} from '../../common/swagger/api-response.decorators.js';
import type { AuthenticatedUser, AuthSessionResponse, PublicUser } from './auth.types.js';
import { AuthService } from './auth.service.js';
import {
  AuthSessionResponseDto,
  LogoutResponseDto,
  PublicUserResponseDto,
} from './dto/auth-response.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { RefreshDto } from './dto/refresh.dto.js';
import { RegisterDto } from './dto/register.dto.js';

@ApiTags('Xác thực')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Post('register')
  @ApiOperation({ summary: 'Đăng ký tài khoản Người mua hoặc Nhà cung cấp' })
  @ApiDataResponse(PublicUserResponseDto, 201, 'Tạo tài khoản thành công; đăng ký không tự động đăng nhập')
  @ApiErrorResponse(400, 'Dữ liệu đăng ký không hợp lệ hoặc cố đăng ký tài khoản Quản trị viên')
  @ApiErrorResponse(409, 'Email đã tồn tại')
  register(@Body() dto: RegisterDto): Promise<PublicUser> {
    return this.authService.register(dto);
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Đăng nhập và tạo phiên làm mới token' })
  @ApiDataResponse(AuthSessionResponseDto, 200, 'Access token và refresh token')
  @ApiErrorResponse(401, 'Email hoặc mật khẩu không chính xác')
  @ApiErrorResponse(403, 'Tài khoản đã bị đình chỉ')
  login(@Body() dto: LoginDto): Promise<AuthSessionResponse> {
    return this.authService.login(dto);
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Làm mới access token và xoay vòng refresh token' })
  @ApiDataResponse(AuthSessionResponseDto, 200, 'Cặp access token và refresh token mới')
  @ApiErrorResponse(401, 'Refresh token không hợp lệ, hết hạn, đã thu hồi hoặc đã được sử dụng')
  refresh(@Body() dto: RefreshDto): Promise<AuthSessionResponse> {
    return this.authService.refresh(dto);
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Đăng xuất và thu hồi phiên refresh token hiện tại',
    description: 'Access token hiện tại vẫn có hiệu lực cho đến khi hết hạn.',
  })
  @ApiDataResponse(LogoutResponseDto, 200, 'Đã thu hồi phiên refresh token')
  @ApiErrorResponse(401, 'Thiếu access token hoặc token không hợp lệ')
  logout(@CurrentUser() user: AuthenticatedUser): Promise<{ message: string }> {
    return this.authService.logout(user);
  }

  @Get('me')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Lấy thông tin người dùng đang đăng nhập' })
  @ApiDataResponse(PublicUserResponseDto, 200, 'Thông tin người dùng đã xác thực')
  @ApiErrorResponse(401, 'Thiếu access token hoặc token không hợp lệ')
  @ApiErrorResponse(403, 'Tài khoản đã bị đình chỉ')
  me(@CurrentUser() user: AuthenticatedUser): PublicUser {
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      phone: user.phone,
      role: user.role,
      accountStatus: user.accountStatus,
    };
  }
}
