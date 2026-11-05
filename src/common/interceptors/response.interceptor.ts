import {
  CallHandler,
  ExecutionContext,
  Injectable,
  StreamableFile,
  type NestInterceptor,
} from '@nestjs/common';
import type { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import type { RequestWithId } from '../middleware/request-id.middleware.js';

interface SuccessEnvelope<T> {
  data: T;
  meta: { requestId: string };
}

@Injectable()
export class ResponseInterceptor<T> implements NestInterceptor<T, SuccessEnvelope<T>> {
  intercept(context: ExecutionContext, next: CallHandler<T>): Observable<SuccessEnvelope<T>> {
    const request = context.switchToHttp().getRequest<RequestWithId>();
    return next.handle().pipe(
      map((data) =>
        data instanceof StreamableFile
          ? (data as unknown as SuccessEnvelope<T>)
          : {
              data,
              meta: { requestId: request.requestId },
            },
      ),
    );
  }
}
