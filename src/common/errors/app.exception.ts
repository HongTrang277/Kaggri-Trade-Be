import { HttpException, type HttpStatus } from '@nestjs/common';
import type { ErrorCode } from './error-code.js';

export class AppException extends HttpException {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    status: HttpStatus,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message, status);
  }
}
