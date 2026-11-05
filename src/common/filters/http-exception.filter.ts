import {
  ArgumentsHost,
  Catch,
  HttpException,
  HttpStatus,
  Logger,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Response } from 'express';
import { AppException } from '../errors/app.exception.js';
import { ErrorCode, type ErrorCode as ErrorCodeType } from '../errors/error-code.js';
import type { RequestWithId } from '../middleware/request-id.middleware.js';

interface ErrorEnvelope {
  error: {
    code: ErrorCodeType;
    message: string;
    details: Record<string, unknown>;
  };
  meta: { requestId: string };
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const response = context.getResponse<Response>();
    const request = context.getRequest<RequestWithId>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code: ErrorCodeType = ErrorCode.INTERNAL_SERVER_ERROR;
    let message = 'An unexpected error occurred';
    let details: Record<string, unknown> = {};

    if (exception instanceof AppException) {
      status = exception.getStatus();
      code = exception.code;
      message = exception.message;
      details = exception.details;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      message = typeof body === 'string' ? body : this.readMessage(body, exception.message);
      code = this.defaultCode(status);
    } else {
      this.logger.error(
        `Unhandled error for request ${request.requestId}`,
        exception instanceof Error ? exception.stack : undefined,
      );
    }

    const body: ErrorEnvelope = {
      error: { code, message, details },
      meta: { requestId: request.requestId },
    };
    response.status(status).json(body);
  }

  private readMessage(body: object, fallback: string): string {
    if ('message' in body) {
      const value = body.message;
      if (typeof value === 'string') return value;
      if (Array.isArray(value)) return value.join(', ');
    }
    return fallback;
  }

  private defaultCode(status: number): ErrorCodeType {
    if (status === HttpStatus.UNAUTHORIZED) return ErrorCode.UNAUTHORIZED;
    if (status === HttpStatus.FORBIDDEN) return ErrorCode.FORBIDDEN;
    if (status === HttpStatus.NOT_FOUND) return ErrorCode.RESOURCE_NOT_FOUND;
    if (status === HttpStatus.BAD_REQUEST) return ErrorCode.VALIDATION_ERROR;
    return ErrorCode.INTERNAL_SERVER_ERROR;
  }
}
