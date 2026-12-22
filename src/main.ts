import 'reflect-metadata';
import { HttpStatus, ValidationPipe } from '@nestjs/common';

(BigInt.prototype as any).toJSON = function () {
  return Number(this) <= Number.MAX_SAFE_INTEGER ? Number(this) : this.toString();
};
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { ValidationError } from 'class-validator';
import { AppModule } from './app.module.js';
import { AppException } from './common/errors/app.exception.js';
import { ErrorCode } from './common/errors/error-code.js';

const validationDetails = (errors: ValidationError[]): Record<string, string[]> => {
  const details: Record<string, string[]> = {};
  const walk = (items: ValidationError[], prefix = ''): void => {
    for (const item of items) {
      const field = prefix ? `${prefix}.${item.property}` : item.property;
      if (item.constraints) details[field] = Object.values(item.constraints);
      if (item.children?.length) walk(item.children, field);
    }
  };
  walk(errors);
  return details;
};

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const config = app.get(ConfigService);
  app.setGlobalPrefix('api/v1');
  app.enableCors({
    origin: config.getOrThrow<string>('CORS_ORIGINS').split(',').filter(Boolean),
    credentials: true,
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      stopAtFirstError: false,
      exceptionFactory: (errors) =>
        new AppException(
          ErrorCode.VALIDATION_ERROR,
          'Invalid request',
          HttpStatus.BAD_REQUEST,
          validationDetails(errors),
        ),
    }),
  );

  const swaggerConfig = new DocumentBuilder()
    .setTitle('API Kaggri Trade')
    .setDescription('API xác thực, quản lý người dùng, tiếp nhận nhà cung cấp và ký thỏa thuận điện tử Kaggri Sign')
    .setVersion('3.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup('api/docs', app, SwaggerModule.createDocument(app, swaggerConfig));

  app.enableShutdownHooks();
  const port = Number(config.getOrThrow<string>('PORT'));
  await app.listen(port, config.get<string>('HOST') ?? '0.0.0.0');
}

void bootstrap();
