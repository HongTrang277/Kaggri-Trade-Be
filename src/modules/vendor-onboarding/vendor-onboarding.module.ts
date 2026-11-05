import { Module } from '@nestjs/common';
import { StorageModule } from '../../storage/storage.module.js';
import { VendorOnboardingController } from './vendor-onboarding.controller.js';
import { VendorOnboardingService } from './vendor-onboarding.service.js';

@Module({ imports: [StorageModule], controllers: [VendorOnboardingController], providers: [VendorOnboardingService], exports: [VendorOnboardingService] })
export class VendorOnboardingModule {}
