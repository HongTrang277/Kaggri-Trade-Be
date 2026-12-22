import { Module } from '@nestjs/common';
import { ProductsModule } from '../products/products.module.js';
import { DebtCoreModule } from '../debt-core/debt-core.module.js';
import { DebtModule } from '../debt/debt.module.js';
import { DemandForecastModule } from '../demand-forecast/demand-forecast.module.js';
import { AssistantController } from './assistant.controller.js';
import { AssistantService } from './assistant.service.js';
import { AssistantToolsService } from './assistant-tools.service.js';
import { GeminiProvider } from './gemini.provider.js';
@Module({imports:[ProductsModule,DebtCoreModule,DebtModule,DemandForecastModule],controllers:[AssistantController],providers:[AssistantService,AssistantToolsService,GeminiProvider]})
export class AssistantModule {}
