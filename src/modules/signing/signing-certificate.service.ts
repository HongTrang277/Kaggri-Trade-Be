import { createHash } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-code.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { SigningCertificate } from '../../generated/prisma/client.js';
import { AgreementSignerRole, SigningCertificateStatus, VendorApplicationStatus } from '../../generated/prisma/enums.js';
import { isIssuedBy, normalizePublicKey, readCertificate, verifyRsaSha256 } from '../../signing-core/certificates.js';
import { AuthService } from '../auth/auth.service.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import type { EnrolCertificateDto, RevokeCertificateDto } from './dto/signing.dto.js';
import { SigningServiceClient } from './signing-service.client.js';

const PROOF_WINDOW_MS = 5 * 60_000;

/** The browser signs this text to prove that it holds the private key of the public key it sends. */
export const enrolmentStatement = (userId: string, issuedAt: string, publicKeySpki: Buffer): string =>
  ['KAGGRI-SIGNING-ENROLMENT-V1', userId, issuedAt, createHash('sha256').update(publicKeySpki).digest('hex')].join('\n');

@Injectable()
export class SigningCertificateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly client: SigningServiceClient,
  ) {}

  async current(user: AuthenticatedUser) {
    const [certificate, identity] = await Promise.all([this.active(user.id), this.identity(user.id)]);
    return { userId: user.id, identity, certificate: certificate ? this.view(certificate) : null, signingAvailable: this.client.configured };
  }

  async enrol(user: AuthenticatedUser, dto: EnrolCertificateDto) {
    const identity = await this.identity(user.id);
    if (!identity) throw new AppException(ErrorCode.APPLICATION_NOT_APPROVED, 'Hồ sơ nhà cung cấp phải được duyệt trước khi đăng ký chữ ký số', HttpStatus.CONFLICT);
    await this.auth.confirmPassword(user.id, dto.password);
    const publicKey = this.provenPublicKey(user.id, dto);
    const root = await this.client.trustedRoot();
    const der = await this.client.issueCertificate({ commonName: identity.representativeName, organization: identity.organization, publicKey, actor: user.id });
    if (!isIssuedBy(der, root)) throw new AppException(ErrorCode.SIGNING_SERVICE_UNAVAILABLE, 'Chứng thư số vừa cấp không thuộc CA tin cậy', HttpStatus.SERVICE_UNAVAILABLE);
    // Only drop the old certificate once the new one exists.
    await this.revokeActive(user, 'Thay bằng chữ ký số mới');
    try {
      return this.view(await this.prisma.signingCertificate.create({ data: this.record(der, AgreementSignerRole.VENDOR, user.id) }));
    } catch (error) {
      // Another enrolment won the race: its certificate stays, this one must not be usable.
      await this.client.revokeCertificate(readCertificate(der).serialNumber, 'Đăng ký trùng', user.id);
      if (typeof error === 'object' && error && 'code' in error && error.code === 'P2002') {
        throw new AppException(ErrorCode.CONFLICT, 'Một yêu cầu đăng ký chữ ký số khác vừa hoàn tất', HttpStatus.CONFLICT);
      }
      throw error;
    }
  }

  async revoke(user: AuthenticatedUser, dto: RevokeCertificateDto) {
    await this.auth.confirmPassword(user.id, dto.password);
    if (!(await this.revokeActive(user, dto.reason?.trim() || 'Người dùng yêu cầu'))) this.required();
    return this.current(user);
  }

  async requireActive(userId: string): Promise<SigningCertificate> {
    const certificate = await this.active(userId);
    if (!certificate || certificate.notAfter <= new Date()) this.required();
    return certificate;
  }

  /** Kaggri has one organisation certificate; its private key stays in the signing service. */
  async platform(): Promise<SigningCertificate> {
    const [der, root] = await Promise.all([this.client.platformCertificate(), this.client.trustedRoot()]);
    if (!isIssuedBy(der, root)) throw new AppException(ErrorCode.SIGNING_SERVICE_UNAVAILABLE, 'Chứng thư số của Kaggri không thuộc CA tin cậy', HttpStatus.SERVICE_UNAVAILABLE);
    const create = this.record(der, AgreementSignerRole.PLATFORM, null);
    return this.prisma.signingCertificate.upsert({ where: { fingerprint: create.fingerprint }, create, update: {} });
  }

  async revocations(serialNumbers: string[]): Promise<Map<string, Date>> {
    const rows = await this.prisma.signingCertificate.findMany({
      where: { serialNumber: { in: serialNumbers }, status: SigningCertificateStatus.REVOKED }, select: { serialNumber: true, revokedAt: true, createdAt: true },
    });
    return new Map(rows.map((row) => [row.serialNumber, row.revokedAt ?? row.createdAt]));
  }

  private active(userId: string): Promise<SigningCertificate | null> {
    return this.prisma.signingCertificate.findFirst({ where: { userId, status: SigningCertificateStatus.ACTIVE } });
  }

  private async identity(userId: string): Promise<{ representativeName: string; organization: string } | null> {
    const application = await this.prisma.vendorApplication.findFirst({
      where: { vendor: { userId }, status: VendorApplicationStatus.APPROVED },
      orderBy: { createdAt: 'desc' }, select: { representativeName: true, legalName: true },
    });
    const [representativeName, organization] = [application?.representativeName?.trim(), application?.legalName?.trim()];
    return representativeName && organization ? { representativeName: representativeName.slice(0, 200), organization: organization.slice(0, 200) } : null;
  }

  private provenPublicKey(userId: string, dto: EnrolCertificateDto): Buffer {
    try {
      const sent = Buffer.from(dto.publicKey, 'base64');
      const publicKey = normalizePublicKey(sent);
      const age = Date.now() - Date.parse(dto.issuedAt);
      if (Math.abs(age) <= PROOF_WINDOW_MS
        && verifyRsaSha256(publicKey, Buffer.from(enrolmentStatement(userId, dto.issuedAt, sent)), Buffer.from(dto.proof, 'base64'))) return publicKey;
    } catch {
      // Falls through to the same answer: the key is not usable.
    }
    throw new AppException(ErrorCode.VALIDATION_ERROR, 'Khóa công khai không hợp lệ hoặc đồng hồ máy tính bị lệch quá 5 phút', HttpStatus.BAD_REQUEST);
  }

  private async revokeActive(user: AuthenticatedUser, reason: string): Promise<boolean> {
    const certificate = await this.active(user.id);
    if (!certificate) return false;
    const revokedAt = await this.client.revokeCertificate(certificate.serialNumber, reason, user.id);
    await this.prisma.$transaction([
      this.prisma.signingCertificate.update({ where: { id: certificate.id }, data: { status: SigningCertificateStatus.REVOKED, revokedAt, revocationReason: reason.slice(0, 200) } }),
      this.prisma.documentSigningSession.updateMany({ where: { certificateId: certificate.id, completedAt: null, revokedAt: null }, data: { revokedAt } }),
    ]);
    return true;
  }

  private record(der: Buffer, signerRole: AgreementSignerRole, userId: string | null) {
    return { ...readCertificate(der), userId, signerRole, certificateDer: new Uint8Array(der) };
  }

  private view(certificate: SigningCertificate) {
    const { id, commonName, organization, serialNumber, fingerprint, status, notBefore, notAfter, createdAt } = certificate;
    return { id, commonName, organization, serialNumber, fingerprint, status, notBefore, notAfter, createdAt };
  }

  private required(): never {
    throw new AppException(ErrorCode.SIGNING_CERTIFICATE_REQUIRED, 'Bạn chưa có chữ ký số còn hiệu lực. Vui lòng đăng ký trước khi ký.', HttpStatus.CONFLICT);
  }
}
