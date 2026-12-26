import 'reflect-metadata';
import { createHash, timingSafeEqual } from 'node:crypto';
import { join, resolve } from 'node:path';
import {
  BadRequestException, Body, type CanActivate, Controller, type ExecutionContext, Get, HttpCode, Inject, Injectable, Module, Post,
  UnauthorizedException, UseGuards, ValidationPipe, type INestApplication,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { IsBase64, IsHexadecimal, IsNotEmpty, IsString, MaxLength } from 'class-validator';
import type { Request } from 'express';
import { EncryptedFileKeyStore } from './key-store.js';
import { SigningAuthority } from './signing-authority.js';

const SERVICE_TOKEN = Symbol('SERVICE_TOKEN');
const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

export class IssueCertificateDto {
  @IsString() @IsNotEmpty() @MaxLength(200) commonName!: string;
  @IsString() @IsNotEmpty() @MaxLength(200) organization!: string;
  @IsBase64() @MaxLength(2000) publicKey!: string;
  @IsString() @IsNotEmpty() @MaxLength(100) actor!: string;
}

export class RevokeCertificateDto {
  @IsHexadecimal() @MaxLength(40) serialNumber!: string;
  @IsString() @IsNotEmpty() @MaxLength(200) reason!: string;
  @IsString() @IsNotEmpty() @MaxLength(100) actor!: string;
}

export class PlatformSignDto {
  @IsBase64() @MaxLength(2000) signedAttributes!: string;
  @IsString() @IsNotEmpty() @MaxLength(100) actor!: string;
  @IsString() @IsNotEmpty() @MaxLength(100) reference!: string;
}

@Injectable()
export class ServiceTokenGuard implements CanActivate {
  constructor(@Inject(SERVICE_TOKEN) private readonly token: string) {}
  canActivate(context: ExecutionContext): boolean {
    const header = context.switchToHttp().getRequest<Request>().get('authorization') ?? '';
    if (!timingSafeEqual(digest(header), digest(`Bearer ${this.token}`))) throw new UnauthorizedException();
    return true;
  }
}

@Controller('internal')
@UseGuards(ServiceTokenGuard)
export class SigningServiceController {
  constructor(@Inject(SigningAuthority) private readonly authority: SigningAuthority) {}

  @Get('certificates')
  certificates() {
    const { root, platform } = this.authority.certificates();
    return { root: root.toString('base64'), platform: platform.toString('base64') };
  }

  @Post('certificates')
  async issue(@Body() dto: IssueCertificateDto) {
    const certificate = await this.guarded(() => this.authority.issueForSigner({
      commonName: dto.commonName, organization: dto.organization, publicKey: Buffer.from(dto.publicKey, 'base64'), actor: dto.actor,
    }));
    return { certificate: certificate.toString('base64') };
  }

  @Post('certificates/revoke') @HttpCode(200)
  async revoke(@Body() dto: RevokeCertificateDto) {
    return { revokedAt: (await this.guarded(() => this.authority.revoke(dto.serialNumber.toLowerCase(), dto.reason, dto.actor))).toISOString() };
  }

  @Post('platform/sign') @HttpCode(200)
  async sign(@Body() dto: PlatformSignDto) {
    const signature = await this.guarded(() => this.authority.signAsPlatform(Buffer.from(dto.signedAttributes, 'base64'), dto.actor, dto.reference));
    return { signature: signature.toString('base64') };
  }

  @Get('revocation-list')
  async revocationList() {
    return { crl: (await this.authority.revocationList()).toString('base64') };
  }

  private async guarded<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : 'Request rejected');
    }
  }
}

@Module({})
class SigningServiceModule {}

export interface SigningServiceOptions {
  directory: string;
  masterKey: string;
  token: string;
}

export async function createSigningService(options: SigningServiceOptions): Promise<INestApplication> {
  if (options.token.length < 32) throw new Error('SIGNING_SERVICE_TOKEN must contain at least 32 characters');
  const directory = resolve(options.directory);
  const authority = new SigningAuthority(directory, new EncryptedFileKeyStore(join(directory, 'keys'), options.masterKey));
  await authority.initialize();
  const app = await NestFactory.create({
    module: SigningServiceModule,
    controllers: [SigningServiceController],
    providers: [ServiceTokenGuard, { provide: SigningAuthority, useValue: authority }, { provide: SERVICE_TOKEN, useValue: options.token }],
  }, { logger: ['error', 'warn'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
  return app;
}
