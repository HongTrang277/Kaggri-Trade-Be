import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDateString, IsEnum, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { VendorApplicationStatus } from '../../../generated/prisma/enums.js';

export class ReviewQueryDto {
  @ApiPropertyOptional({ enum: VendorApplicationStatus }) @IsOptional() @IsEnum(VendorApplicationStatus) status?: VendorApplicationStatus;
  @ApiPropertyOptional() @IsOptional() @IsString() search?: string;
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @ApiPropertyOptional({ default: 20 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
  @ApiPropertyOptional() @IsOptional() @IsDateString() submittedFrom?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() submittedTo?: string;
}
