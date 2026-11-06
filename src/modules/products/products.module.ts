import { Module } from '@nestjs/common';
import { StorageModule } from '../../storage/storage.module.js';
import { VendorEligibilityModule } from '../vendor-eligibility/vendor-eligibility.module.js';
import { ProductsService } from './products.service.js';
import { AdminCategoriesController, AdminProductsController, CategoriesController, PublicProductsController, VendorProductsController } from './products.controllers.js';
@Module({ imports: [StorageModule, VendorEligibilityModule], controllers: [CategoriesController, AdminCategoriesController, VendorProductsController, AdminProductsController, PublicProductsController], providers: [ProductsService] })
export class ProductsModule {}
