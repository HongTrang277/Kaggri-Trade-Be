import { ApiProperty } from '@nestjs/swagger';
import { IsJWT, IsString } from 'class-validator';

export class RefreshDto {
  @ApiProperty({ description: 'Refresh token returned by login or refresh' })
  @IsString()
  @IsJWT()
  refreshToken!: string;
}
