import { Module } from '@nestjs/common';
import { StorageModule } from '../../storage/storage.module.js';
import { DebtCoreModule } from '../debt-core/debt-core.module.js';
import { VendorEligibilityModule } from '../vendor-eligibility/vendor-eligibility.module.js';
import { ProductsService } from './products.service.js';
import {
  AdminCategoriesController,
  AdminCommoditiesController,
  AdminCommodityVarietiesController,
  AdminProductGradesController,
  AdminProductsController,
  CategoriesController,
  CommoditiesController,
  MarketRegionsController,
  ProductGradesController,
  PublicProductsController,
  VendorCategoriesController,
  VendorProductsController,
  VendorWarehousesController,
} from './products.controllers.js';

@Module({
  imports: [StorageModule, VendorEligibilityModule, DebtCoreModule],
  controllers: [
    CategoriesController,
    CommoditiesController,
    ProductGradesController,
    MarketRegionsController,
    VendorWarehousesController,
    VendorCategoriesController,
    AdminCategoriesController,
    AdminCommoditiesController,
    AdminCommodityVarietiesController,
    AdminProductGradesController,
    VendorProductsController,
    AdminProductsController,
    PublicProductsController,
  ],
  providers: [ProductsService],
  exports: [ProductsService],
})
export class ProductsModule {}
