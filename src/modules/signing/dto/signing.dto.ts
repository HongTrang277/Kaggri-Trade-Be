import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { Equals, IsBase64, IsEnum, IsInt, IsISO8601, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { SigningDocumentStatus } from '../../../generated/prisma/enums.js';

export class SigningDocumentQueryDto {
  @ApiPropertyOptional({ enum: SigningDocumentStatus }) @IsOptional() @IsEnum(SigningDocumentStatus)
  status?: SigningDocumentStatus;

  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit = 20;
}

export class EnrolCertificateDto {
  @ApiProperty({ description: 'Mật khẩu tài khoản, để xác nhận đúng người đăng ký' }) @IsString() @IsNotEmpty() @MaxLength(200)
  password!: string;

  @ApiProperty({ description: 'Khóa công khai RSA (SPKI, base64). Khóa bí mật không được gửi lên.' }) @IsBase64() @MaxLength(2000)
  publicKey!: string;

  @ApiProperty({ description: 'Thời điểm tạo bằng chứng giữ khóa' }) @IsISO8601({ strict: true })
  issuedAt!: string;

  @ApiProperty({ description: 'Chữ ký trên nội dung đăng ký, chứng minh người gửi giữ khóa bí mật (base64)' }) @IsBase64() @MaxLength(2000)
  proof!: string;
}

export class RevokeCertificateDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(200)
  password!: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200)
  reason?: string;
}

export class CompleteDocumentSigningDto {
  @ApiProperty({ description: 'Phải là true: người ký đồng ý với nội dung tài liệu' }) @Equals(true)
  consent!: true;

  @ApiPropertyOptional({ description: 'Nhà cung cấp: giá trị chữ ký tạo tại trình duyệt (base64)' }) @IsOptional() @IsBase64() @MaxLength(2000)
  signature?: string;

  @ApiPropertyOptional({ description: 'Quản trị viên: mật khẩu tài khoản để cho phép dùng khóa của Kaggri' }) @IsOptional() @IsString() @MaxLength(200)
  password?: string;
}
