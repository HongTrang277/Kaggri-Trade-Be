import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import type { Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { UserRole } from '../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CreateCategoryDto, ImageMetadataDto, InventoryAdjustmentDto, PageQueryDto, PreorderDto, ProductContentDto, ProductDecisionDto, UpdateCategoryDto, UpdateProductDto, VisibilityDto } from './dto/product.dto.js';
import { ProductsService } from './products.service.js';
import { ApiDataResponse } from '../../common/swagger/api-response.decorators.js';
import { ProductCatalogResponseDto, PublicProductResponseDto } from './dto/product-response.dto.js';
import { ProductApiErrors } from './product-api.decorator.js';

@ApiTags('Danh mục sản phẩm') @Controller('categories')
@ProductApiErrors()
export class CategoriesController {
  constructor(private readonly service: ProductsService) {}
  @Public() @Get() @ApiOperation({ summary: 'Xem các danh mục đang hoạt động' }) list() { return this.service.listCategories(); }
}

@ApiTags('Quản trị danh mục') @ApiBearerAuth() @Roles(UserRole.ADMIN) @Controller('admin/categories')
@ProductApiErrors()
export class AdminCategoriesController {
  constructor(private readonly service: ProductsService) {}
  @Post() @ApiOperation({ summary: 'Quản trị viên tạo danh mục' }) create(@CurrentUser() u: AuthenticatedUser, @Body() dto: CreateCategoryDto) { return this.service.createCategory(dto, u.id); }
  @Patch(':categoryId') @ApiOperation({ summary: 'Quản trị viên cập nhật danh mục' }) update(@CurrentUser() u: AuthenticatedUser, @Param('categoryId') id: string, @Body() dto: UpdateCategoryDto) { return this.service.updateCategory(id, dto, u.id); }
}

@ApiTags('Sản phẩm của nhà cung cấp') @ApiBearerAuth() @Roles(UserRole.VENDOR) @Controller('vendor/products')
@ProductApiErrors()
export class VendorProductsController {
  constructor(private readonly service: ProductsService) {}
  @Get(':productId/revisions') @ApiOperation({ summary: 'Xem lịch sử phiên bản sản phẩm' }) revisions(@CurrentUser() u: AuthenticatedUser, @Param('productId') id: string) { return this.service.revisions(u.id, id); }
  @Patch(':productId/visibility') @ApiOperation({ summary: 'Ẩn, lưu trữ hoặc kích hoạt sản phẩm đã duyệt' }) visibility(@CurrentUser() u: AuthenticatedUser, @Param('productId') id: string, @Body() d: VisibilityDto) { return this.service.visibility(u.id, id, d.visibility); }
  @Get() @ApiOperation({ summary: 'Liệt kê sản phẩm thuộc nhà cung cấp' }) list(@CurrentUser() u: AuthenticatedUser, @Query() q: PageQueryDto) { return this.service.listOwn(u.id, q); }
  @Post() @ApiOperation({ summary: 'Tạo sản phẩm nháp và tồn kho ban đầu' }) create(@CurrentUser() u: AuthenticatedUser, @Body() d: ProductContentDto) { return this.service.createProduct(u.id, d); }
  @Get(':productId') @ApiOperation({ summary: 'Xem chi tiết, revision và lịch sử duyệt' }) detail(@CurrentUser() u: AuthenticatedUser, @Param('productId') id: string) { return this.service.ownDetail(u.id, id); }
  @Patch(':productId') @ApiOperation({ summary: 'Cập nhật revision có thể chỉnh sửa' }) update(@CurrentUser() u: AuthenticatedUser, @Param('productId') id: string, @Body() d: UpdateProductDto) { return this.service.updateProduct(u.id, id, d); }
  @Post(':productId/submit') @ApiOperation({ summary: 'Gửi revision để quản trị viên xét duyệt' }) submit(@CurrentUser() u: AuthenticatedUser, @Param('productId') id: string) { return this.service.submit(u.id, id); }
  @Post(':productId/images') @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } })) @ApiConsumes('multipart/form-data') @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' }, altText: { type: 'string' }, displayOrder: { type: 'integer' }, isMain: { type: 'boolean' } } } }) @ApiOperation({ summary: 'Tải ảnh vào revision đang chỉnh sửa' }) image(@CurrentUser() u: AuthenticatedUser, @Param('productId') id: string, @Body() d: ImageMetadataDto, @UploadedFile() f?: Express.Multer.File) { return this.service.uploadImage(u.id, id, d, f); }
  @Patch(':productId/images/:imageId') @ApiOperation({ summary: 'Cập nhật mô tả, thứ tự hoặc ảnh chính' }) imageUpdate(@CurrentUser() u: AuthenticatedUser, @Param('productId') p: string, @Param('imageId') i: string, @Body() d: ImageMetadataDto) { return this.service.updateImage(u.id, p, i, d); }
  @Delete(':productId/images/:imageId') @ApiOperation({ summary: 'Gỡ ảnh khỏi revision đang chỉnh sửa' }) imageDelete(@CurrentUser() u: AuthenticatedUser, @Param('productId') p: string, @Param('imageId') i: string) { return this.service.deleteImage(u.id, p, i); }
  @Get(':productId/inventory') @ApiOperation({ summary: 'Xem tồn kho và khả dụng' }) inventory(@CurrentUser() u: AuthenticatedUser, @Param('productId') id: string) { return this.service.inventory(u.id, id); }
  @Patch(':productId/inventory') @ApiOperation({ summary: 'Điều chỉnh tồn kho nguyên tử và ghi lịch sử' }) adjust(@CurrentUser() u: AuthenticatedUser, @Param('productId') id: string, @Body() d: InventoryAdjustmentDto) { return this.service.adjustInventory(u.id, id, d); }
  @Get(':productId/inventory/history') @ApiOperation({ summary: 'Xem lịch sử điều chỉnh tồn kho' }) history(@CurrentUser() u: AuthenticatedUser, @Param('productId') id: string) { return this.service.inventoryHistory(u.id, id); }
  @Patch(':productId/preorder') @ApiOperation({ summary: 'Cấu hình đặt trước và thời gian chuẩn bị' }) preorder(@CurrentUser() u: AuthenticatedUser, @Param('productId') id: string, @Body() d: PreorderDto) { return this.service.preorder(u.id, id, d); }
}

@ApiTags('Quản trị sản phẩm') @ApiBearerAuth() @Roles(UserRole.ADMIN) @Controller('admin/products')
@ProductApiErrors()
export class AdminProductsController {
  constructor(private readonly service: ProductsService) {}
  @Get() @ApiOperation({ summary: 'Liệt kê sản phẩm và hồ sơ đang chờ duyệt' }) list(@CurrentUser() u: AuthenticatedUser, @Query() q: PageQueryDto) { return this.service.adminList(q, u.id); }
  @Get(':productId') @ApiOperation({ summary: 'Xem toàn bộ revision và lịch sử xét duyệt' }) detail(@Param('productId') id: string) { return this.service.adminDetail(id); }
  @Post(':productId/decision') @ApiOperation({ summary: 'Phê duyệt, yêu cầu sửa hoặc từ chối revision' }) decision(@CurrentUser() u: AuthenticatedUser, @Param('productId') id: string, @Body() d: ProductDecisionDto) { return this.service.decide(u.id, id, d); }
}

@ApiTags('Danh mục hàng hóa công khai') @Controller('products')
@ProductApiErrors()
export class PublicProductsController {
  constructor(private readonly service: ProductsService) {}
  @ApiDataResponse(ProductCatalogResponseDto, 200, 'Danh sách sản phẩm đã duyệt và thông tin phân trang')
  @Public() @Get() @ApiOperation({ summary: 'Tìm kiếm sản phẩm đã duyệt của nhà cung cấp đủ điều kiện' }) list(@Query() q: PageQueryDto) { return this.service.catalog(q); }
  @Public() @Get(':productId/images/:imageId') @ApiOperation({ summary: 'Xem ảnh thuộc revision đang công khai' }) async image(@Param('productId') p: string, @Param('imageId') i: string, @Res() res: Response): Promise<void> {
    const file = await this.service.publicImage(p, i);
    if (file.redirectUrl) {
      res.redirect(file.redirectUrl);
      return;
    }
    res.type(file.mimeType).send(file.data);
  }
  @ApiDataResponse(PublicProductResponseDto, 200, 'Sản phẩm công khai, không bao gồm thông tin riêng tư của Vendor')
  @Public() @Get(':slug') @ApiOperation({ summary: 'Xem chi tiết sản phẩm công khai theo slug' }) detail(@Param('slug') slug: string) { return this.service.publicDetail(slug); }
}
