import { Module } from '@nestjs/common';
import { VendorEligibilityController } from './vendor-eligibility.controller.js';
import { VendorEligibilityService } from './vendor-eligibility.service.js';

@Module({ controllers: [VendorEligibilityController], providers: [VendorEligibilityService], exports: [VendorEligibilityService] })
export class VendorEligibilityModule {}
