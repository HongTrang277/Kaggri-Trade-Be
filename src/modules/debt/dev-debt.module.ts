import { Module } from '@nestjs/common';
import { DevDebtController } from './controllers/dev-debt.controller.js';
import { DebtModule } from './debt.module.js';

@Module({ imports: [DebtModule], controllers: [DevDebtController] })
export class DevDebtModule {}
