import { Body, Controller, Delete, Get, Header, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { IsBoolean, IsOptional, IsString, IsUUID, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { UserRole } from '../../generated/prisma/enums.js';
import { AssistantService } from './assistant.service.js';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';

class ContextDto {
  @IsOptional() @IsString() @MaxLength(80) page?:string;
  @IsOptional() @IsUUID() checkoutQuoteId?:string;
  @IsOptional() @IsString() @MaxLength(200) productSlug?:string;
}
class SendDto {
  @IsUUID() clientMessageId!:string;
  @IsString() @MinLength(1) @MaxLength(2000) message!:string;
  @IsOptional() @ValidateNested() @Type(()=>ContextDto) context?:ContextDto;
}
class UpdateDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(100) title?:string;
  @IsOptional() @IsBoolean() archived?:boolean;
}
@ApiTags('Kaggri Assistant')
@ApiBearerAuth()
@Roles(UserRole.BUYER,UserRole.VENDOR,UserRole.ADMIN)
@Controller('assistant')
export class AssistantController {
  constructor(private readonly service:AssistantService){}
  @Get('capabilities') @Header('Cache-Control','private, no-store') capabilities(@CurrentUser() user:AuthenticatedUser){return this.service.capabilities(user);}
  @Get('conversations') @Header('Cache-Control','private, no-store') list(@CurrentUser() user:AuthenticatedUser){return this.service.list(user);}
  @Post('conversations') create(@CurrentUser() user:AuthenticatedUser){return this.service.create(user);}
  @Get('conversations/:id/messages') @Header('Cache-Control','private, no-store') messages(@CurrentUser() user:AuthenticatedUser,@Param('id',ParseUUIDPipe) id:string,@Query('page') page?:string){return this.service.messages(user,id,Math.min(1000,Math.max(1,Math.floor(Number(page)||1))));}
  @Post('conversations/:id/messages') @Header('Cache-Control','private, no-store') send(@CurrentUser() user:AuthenticatedUser,@Param('id',ParseUUIDPipe) id:string,@Body() dto:SendDto){return this.service.send(user,id,dto.message,dto.clientMessageId,dto.context??{});}
  @Patch('conversations/:id') update(@CurrentUser() user:AuthenticatedUser,@Param('id',ParseUUIDPipe) id:string,@Body() dto:UpdateDto){return this.service.update(user,id,dto.title,dto.archived);}
  @Delete('conversations/:id') delete(@CurrentUser() user:AuthenticatedUser,@Param('id',ParseUUIDPipe) id:string){return this.service.delete(user,id);}
}
