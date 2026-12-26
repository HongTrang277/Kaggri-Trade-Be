import { Module } from '@nestjs/common';
import { StorageModule } from '../../storage/storage.module.js';
import { SigningModule } from '../signing/signing.module.js';
import { AdminAgreementController, VendorAgreementController } from './agreement.controllers.js';
import { AgreementService } from './agreement.service.js';

@Module({ imports: [StorageModule, SigningModule], controllers: [VendorAgreementController, AdminAgreementController], providers: [AgreementService], exports: [AgreementService] })
export class AgreementModule {}
