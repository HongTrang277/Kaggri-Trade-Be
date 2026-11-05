import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AccountStatus } from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../../database/prisma.service.js';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import type { AccessTokenPayload, AuthenticatedUser } from '../auth.types.js';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.getOrThrow<string>('JWT_ACCESS_SECRET'),
      algorithms: ['HS256'],
    });
  }

  async validate(payload: AccessTokenPayload): Promise<AuthenticatedUser> {
    if (payload.type !== 'access' || !payload.sid) {
      throw new AppException(ErrorCode.UNAUTHORIZED, 'Invalid access token', HttpStatus.UNAUTHORIZED);
    }

    const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user) {
      throw new AppException(ErrorCode.UNAUTHORIZED, 'Invalid access token', HttpStatus.UNAUTHORIZED);
    }
    if (user.accountStatus === AccountStatus.SUSPENDED) {
      throw new AppException(
        ErrorCode.ACCOUNT_SUSPENDED,
        'This account is suspended',
        HttpStatus.FORBIDDEN,
      );
    }

    return {
      id: user.id,
      sessionId: payload.sid,
      email: user.email,
      fullName: user.fullName,
      phone: user.phone,
      role: user.role,
      accountStatus: user.accountStatus,
    };
  }
}
