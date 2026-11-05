import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { UserRole } from '../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { VendorEligibilityService } from './vendor-eligibility.service.js';

@ApiTags('vendor eligibility') @ApiBearerAuth() @Roles(UserRole.VENDOR) @Controller('vendor/selling-eligibility')
export class VendorEligibilityController {
  constructor(private readonly service: VendorEligibilityService) {}
  @Get() get(@CurrentUser() user: AuthenticatedUser) { return this.service.getEligibility(user.id); }
}
