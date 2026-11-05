import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsEnum, IsString, Length } from 'class-validator';
import { SignatureMethod } from '../../../generated/prisma/enums.js';

export class CompleteSigningDto {
  @ApiProperty({ enum: SignatureMethod }) @IsEnum(SignatureMethod)
  method!: SignatureMethod;
  @ApiProperty() @IsString() @Length(64, 64)
  expectedDocumentHash!: string;
  @ApiProperty({ description: 'Must explicitly be true' })
  @Transform(({ value }): boolean => value === true || value === 'true')
  @IsBoolean()
  consent!: boolean;
}
