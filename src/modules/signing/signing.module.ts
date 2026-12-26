import { Module } from '@nestjs/common';
import { StorageModule } from '../../storage/storage.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { DocumentSigningService } from './document-signing.service.js';
import { SigningCertificateService } from './signing-certificate.service.js';
import { SigningController } from './signing.controller.js';
import { SigningServiceClient } from './signing-service.client.js';

@Module({
  imports: [AuthModule, StorageModule],
  controllers: [SigningController],
  providers: [DocumentSigningService, SigningCertificateService, SigningServiceClient],
  exports: [DocumentSigningService],
})
export class SigningModule {}
