import { Module } from '@nestjs/common';
import { StorageModule } from '../../storage/storage.module.js';
import { AdminAgreementController, VendorAgreementController } from './agreement.controllers.js';
import { AgreementService } from './agreement.service.js';

@Module({ imports: [StorageModule], controllers: [VendorAgreementController, AdminAgreementController], providers: [AgreementService], exports: [AgreementService] })
export class AgreementModule {}
