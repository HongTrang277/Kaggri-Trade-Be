import { Module } from '@nestjs/common';
import { StorageModule } from '../../storage/storage.module.js';
import { AgreementModule } from '../agreements/agreement.module.js';
import { AdminVendorReviewController } from './admin-vendor-review.controller.js';
import { AdminVendorReviewService } from './admin-vendor-review.service.js';

@Module({ imports: [StorageModule, AgreementModule], controllers: [AdminVendorReviewController], providers: [AdminVendorReviewService] })
export class AdminVendorReviewModule {}
