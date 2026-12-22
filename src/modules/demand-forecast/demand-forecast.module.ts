import { Module } from '@nestjs/common';
import {
  AdminDemandForecastController,
  MarketDemandController,
  VendorDemandController,
} from './demand-forecast.controllers.js';
import { DemandForecastService } from './demand-forecast.service.js';

@Module({
  controllers: [VendorDemandController, MarketDemandController, AdminDemandForecastController],
  providers: [DemandForecastService],
  exports: [DemandForecastService],
})
export class DemandForecastModule {}
