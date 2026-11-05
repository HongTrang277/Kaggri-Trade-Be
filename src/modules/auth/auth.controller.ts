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

@ApiTags('authentication')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Post('register')
  @ApiOperation({ summary: 'Register a Buyer or Vendor account' })
  @ApiDataResponse(PublicUserResponseDto, 201, 'Account created; registration does not issue a session')
  @ApiErrorResponse(400, 'Invalid registration request or attempted Admin registration')
  @ApiErrorResponse(409, 'Email already exists')
  register(@Body() dto: RegisterDto): Promise<PublicUser> {
    return this.authService.register(dto);
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Authenticate and create a refresh session' })
  @ApiDataResponse(AuthSessionResponseDto, 200, 'Access and refresh tokens')
  @ApiErrorResponse(401, 'Invalid credentials')
  @ApiErrorResponse(403, 'Account suspended')
  login(@Body() dto: LoginDto): Promise<AuthSessionResponse> {
    return this.authService.login(dto);
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Rotate a valid refresh token' })
  @ApiDataResponse(AuthSessionResponseDto, 200, 'Rotated access and refresh tokens')
  @ApiErrorResponse(401, 'Invalid, expired, revoked, or reused refresh token')
  refresh(@Body() dto: RefreshDto): Promise<AuthSessionResponse> {
    return this.authService.refresh(dto);
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Revoke the current refresh session',
    description: 'The current stateless access token remains valid until it expires.',
  })
  @ApiDataResponse(LogoutResponseDto, 200, 'Refresh session revoked')
  @ApiErrorResponse(401, 'Missing or invalid access token')
  logout(@CurrentUser() user: AuthenticatedUser): Promise<{ message: string }> {
    return this.authService.logout(user);
  }

  @Get('me')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Return the authenticated user' })
  @ApiDataResponse(PublicUserResponseDto, 200, 'Authenticated user')
  @ApiErrorResponse(401, 'Missing or invalid access token')
  @ApiErrorResponse(403, 'Account suspended')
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
