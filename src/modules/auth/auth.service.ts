import { createHash, randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { AccountStatus, UserRole } from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-code.js';
import type { LoginDto } from './dto/login.dto.js';
import type { RefreshDto } from './dto/refresh.dto.js';
import type { RegisterDto } from './dto/register.dto.js';
import type {
  AccessTokenPayload,
  AuthSessionResponse,
  AuthenticatedUser,
  PublicUser,
  RefreshTokenPayload,
} from './auth.types.js';

type UserRecord = Omit<AuthenticatedUser, 'sessionId'> & { passwordHash: string };

@Injectable()
export class AuthService {
  private readonly accessSecret: string;
  private readonly refreshSecret: string;
  private readonly accessTtlSeconds: number;
  private readonly refreshTtlSeconds: number;
  private readonly dummyHash: Promise<string>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    config: ConfigService,
  ) {
    this.accessSecret = config.getOrThrow<string>('JWT_ACCESS_SECRET');
    this.refreshSecret = config.getOrThrow<string>('JWT_REFRESH_SECRET');
    this.accessTtlSeconds = Number(config.getOrThrow<string>('JWT_ACCESS_TTL_SECONDS'));
    this.refreshTtlSeconds = Number(config.getOrThrow<string>('JWT_REFRESH_TTL_SECONDS'));
    this.dummyHash = this.hashPassword('dummy-password-used-only-for-timing');
  }

  async register(dto: RegisterDto): Promise<PublicUser> {
    if (dto.role !== UserRole.BUYER && dto.role !== UserRole.VENDOR) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Public registration is only available to Buyers and Vendors',
        HttpStatus.BAD_REQUEST,
        { field: 'role' },
      );
    }
    if (dto.role === UserRole.BUYER && !dto.buyerType) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'buyerType is required for BUYER registration',
        HttpStatus.BAD_REQUEST,
        { field: 'buyerType' },
      );
    }

    const email = dto.email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (existing) this.throwDuplicateEmail();

    const passwordHash = await this.hashPassword(dto.password);
    try {
      const user = await this.prisma.$transaction(async (transaction) => {
        return transaction.user.create({
          data: {
            email,
            passwordHash,
            fullName: dto.fullName.trim(),
            ...(dto.phone ? { phone: dto.phone } : {}),
            role: dto.role,
            accountStatus:
              dto.role === UserRole.BUYER
                ? AccountStatus.ACTIVE
                : AccountStatus.ONBOARDING_REQUIRED,
            ...(dto.role === UserRole.BUYER
              ? { buyerProfile: { create: { buyerType: dto.buyerType! } } }
              : { vendorProfile: { create: {} } }),
          },
        });
      });
      return this.toPublicUser(user);
    } catch (error: unknown) {
      if (this.isUniqueConstraintError(error)) this.throwDuplicateEmail();
      throw error;
    }
  }

  async login(dto: LoginDto): Promise<AuthSessionResponse> {
    const email = dto.email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email } });
    const hash = user?.passwordHash ?? (await this.dummyHash);
    const validPassword = await argon2.verify(hash, dto.password);

    if (!user || !validPassword) {
      throw new AppException(
        ErrorCode.INVALID_CREDENTIALS,
        'Invalid email or password',
        HttpStatus.UNAUTHORIZED,
      );
    }
    if (user.accountStatus === AccountStatus.SUSPENDED) this.throwSuspended();

    return this.createSession(user);
  }

  /** Asks a signed-in user for their password again before a sensitive action. */
  async confirmPassword(userId: string, password: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
    if (!(await argon2.verify(user?.passwordHash ?? (await this.dummyHash), password)) || !user) {
      // 403, not 401: the session is still valid, so clients must not sign the user out.
      throw new AppException(ErrorCode.INVALID_CREDENTIALS, 'Mật khẩu không đúng', HttpStatus.FORBIDDEN);
    }
  }

  async refresh(dto: RefreshDto): Promise<AuthSessionResponse> {
    let payload: RefreshTokenPayload;
    try {
      payload = await this.jwt.verifyAsync<RefreshTokenPayload>(dto.refreshToken, {
        secret: this.refreshSecret,
        algorithms: ['HS256'],
      });
      if (payload.type !== 'refresh' || !payload.sid || !payload.sub) throw new Error('Invalid type');
    } catch {
      this.throwInvalidRefresh();
    }

    const presentedHash = this.hashToken(dto.refreshToken);
    const now = new Date();
    const newSessionId = randomUUID();

    return this.prisma.$transaction(async (transaction) => {
      const revoked = await transaction.refreshSession.updateMany({
        where: {
          id: payload.sid,
          userId: payload.sub,
          tokenHash: presentedHash,
          revokedAt: null,
          expiresAt: { gt: now },
        },
        data: { revokedAt: now },
      });
      if (revoked.count !== 1) this.throwInvalidRefresh();

      const user = await transaction.user.findUnique({ where: { id: payload.sub } });
      if (!user) this.throwInvalidRefresh();
      if (user.accountStatus === AccountStatus.SUSPENDED) this.throwSuspended();

      const tokens = await this.signTokens(user, newSessionId);
      await transaction.refreshSession.create({
        data: {
          id: newSessionId,
          userId: user.id,
          tokenHash: this.hashToken(tokens.refreshToken),
          expiresAt: this.expiresAt(this.refreshTtlSeconds),
        },
      });
      return this.toSessionResponse(user, tokens);
    });
  }

  async logout(user: AuthenticatedUser): Promise<{ message: string }> {
    await this.prisma.refreshSession.updateMany({
      where: { id: user.sessionId, userId: user.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return { message: 'Logged out successfully' };
  }

  private async createSession(user: UserRecord): Promise<AuthSessionResponse> {
    const sessionId = randomUUID();
    const tokens = await this.signTokens(user, sessionId);
    await this.prisma.refreshSession.create({
      data: {
        id: sessionId,
        userId: user.id,
        tokenHash: this.hashToken(tokens.refreshToken),
        expiresAt: this.expiresAt(this.refreshTtlSeconds),
      },
    });
    return this.toSessionResponse(user, tokens);
  }

  private async signTokens(
    user: UserRecord,
    sessionId: string,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const accessPayload: AccessTokenPayload = {
      sub: user.id,
      sid: sessionId,
      role: user.role,
      type: 'access',
    };
    const refreshPayload: RefreshTokenPayload = {
      sub: user.id,
      sid: sessionId,
      type: 'refresh',
    };

    const [accessToken, refreshToken] = await Promise.all([
      this.jwt.signAsync(accessPayload, {
        secret: this.accessSecret,
        expiresIn: this.accessTtlSeconds,
        algorithm: 'HS256',
      }),
      this.jwt.signAsync(refreshPayload, {
        secret: this.refreshSecret,
        expiresIn: this.refreshTtlSeconds,
        algorithm: 'HS256',
      }),
    ]);
    return { accessToken, refreshToken };
  }

  private async hashPassword(password: string): Promise<string> {
    return argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
    });
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private expiresAt(ttlSeconds: number): Date {
    return new Date(Date.now() + ttlSeconds * 1000);
  }

  private toPublicUser(user: UserRecord): PublicUser {
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      phone: user.phone,
      role: user.role,
      accountStatus: user.accountStatus,
    };
  }

  private toSessionResponse(
    user: UserRecord,
    tokens: { accessToken: string; refreshToken: string },
  ): AuthSessionResponse {
    return {
      ...tokens,
      tokenType: 'Bearer',
      accessTokenExpiresIn: this.accessTtlSeconds,
      refreshTokenExpiresIn: this.refreshTtlSeconds,
      user: this.toPublicUser(user),
    };
  }

  private isUniqueConstraintError(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';
  }

  private throwDuplicateEmail(): never {
    throw new AppException(
      ErrorCode.EMAIL_ALREADY_EXISTS,
      'An account with this email already exists',
      HttpStatus.CONFLICT,
    );
  }

  private throwInvalidRefresh(): never {
    throw new AppException(
      ErrorCode.INVALID_REFRESH_TOKEN,
      'Refresh token is invalid, expired, revoked, or already used',
      HttpStatus.UNAUTHORIZED,
    );
  }

  private throwSuspended(): never {
    throw new AppException(
      ErrorCode.ACCOUNT_SUSPENDED,
      'This account is suspended',
      HttpStatus.FORBIDDEN,
    );
  }
}
