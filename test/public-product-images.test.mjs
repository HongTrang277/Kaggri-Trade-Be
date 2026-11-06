import 'reflect-metadata';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Catch, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { PublicProductsController } from '../dist/modules/products/products.controllers.js';
import { ProductsService } from '../dist/modules/products/products.service.js';
import { ResponseInterceptor } from '../dist/common/interceptors/response.interceptor.js';

for (const mode of ['external', 'local']) {
  test(`image endpoint sends exactly one ${mode} response with the global interceptor`, async () => {
    const errors = [];
    class CaptureFilter {
      catch(error, host) {
        errors.push(error);
        const response = host.switchToHttp().getResponse();
        if (!response.headersSent) response.status(500).end();
      }
    }
    Catch()(CaptureFilter);
    const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    class ImageTestModule {}
    Module({
      controllers: [PublicProductsController],
      providers: [{ provide: ProductsService, useValue: {
        publicImage: async () => mode === 'external'
          ? { redirectUrl: 'https://example.com/photo.jpg' }
          : { data: bytes, mimeType: 'image/png' },
      } }],
    })(ImageTestModule);
    const app = await NestFactory.create(ImageTestModule, { logger: false });
    app.useGlobalInterceptors(new ResponseInterceptor());
    app.useGlobalFilters(new CaptureFilter());
    try {
      await app.init();
      const response = await request(app.getHttpServer()).get('/products/product/images/image');
      if (mode === 'external') {
        assert.equal(response.status, 302);
        assert.equal(response.headers.location, 'https://example.com/photo.jpg');
      } else {
        assert.equal(response.status, 200);
        assert.match(response.headers['content-type'], /^image\/png/);
        assert.deepEqual(response.body, bytes);
      }
      assert.deepEqual(errors, []);
    } finally {
      await app.close();
    }
  });
}
