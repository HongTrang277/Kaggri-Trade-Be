import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from './common/decorators/public.decorator.js';

@ApiTags('Sức khỏe hệ thống')
@Controller('health')
export class AppController {
  @Public()
  @Get()
  @ApiOperation({ summary: 'Kiểm tra trạng thái hoạt động của API' })
  health(): { status: string } {
    return { status: 'ok' };
  }
}
