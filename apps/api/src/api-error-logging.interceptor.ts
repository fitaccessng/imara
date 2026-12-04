import { randomUUID } from 'node:crypto';
import { HttpException, Injectable, Logger, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';
import type { Request, Response } from 'express';
import { catchError, throwError, type Observable } from 'rxjs';

@Injectable()
export class ApiErrorLoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger(ApiErrorLoggingInterceptor.name);

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const requestId = randomUUID();
    response.setHeader('X-Request-Id', requestId);

    return next.handle().pipe(catchError((error: unknown) => {
      const status = error instanceof HttpException ? error.getStatus() : 500;
      if (status >= 500) {
        const errorName = error instanceof Error ? error.name : 'UnknownError';
        this.logger.error(
          `requestId=${requestId} method=${request.method} path=${request.path} status=${status} error=${errorName}`,
        );
        Sentry.logger.error('API request failed', {
          request_id: requestId,
          method: request.method,
          status,
          error_name: errorName,
        });
        if (error instanceof HttpException) {
          const safeError = new Error(errorName);
          safeError.name = errorName;
          if (error.stack) {
            safeError.stack = [
              safeError.toString(),
              ...error.stack.split('\n').slice(1),
            ].join('\n');
          }
          Sentry.withScope((scope) => {
            scope.setTag('request_id', requestId);
            scope.setTag('http.method', request.method);
            scope.setTag('http.status_code', String(status));
            Sentry.captureException(safeError);
          });
        }
      }
      return throwError(() => error);
    }));
  }
}
