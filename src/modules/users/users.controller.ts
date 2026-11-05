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

@ApiTags('users')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('me')
  @ApiOperation({ summary: 'Return the authenticated user profile' })
  @ApiDataResponse(UserProfileResponseDto, 200, 'Authenticated user profile')
  @ApiErrorResponse(401, 'Missing or invalid access token')
  getMe(@CurrentUser() user: AuthenticatedUser) {
    return this.usersService.getMyProfile(user.id);
  }

  @Patch('me')
  @ApiOperation({ summary: 'Update permitted fields on the authenticated user profile' })
  @ApiDataResponse(UserProfileResponseDto, 200, 'Updated user profile')
  @ApiErrorResponse(400, 'Invalid or immutable field')
  @ApiErrorResponse(403, 'Field is not permitted for this user type')
  updateMe(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateProfileDto) {
    return this.usersService.updateMyProfile(user.id, dto);
  }
}
