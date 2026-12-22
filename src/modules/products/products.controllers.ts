import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import type { Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { UserRole } from '../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import {
  CreateCategoryDto,
  CreateCommodityDto,
  CreateCommodityVarietyDto,
  CreateProductGradeDto,
  ImageMetadataDto,
  InventoryAdjustmentDto,
  PageQueryDto,
  PreorderDto,
  ProductContentDto,
  ProductDecisionDto,
  UpdateCategoryDto,
  UpdateCommodityDto,
  UpdateCommodityVarietyDto,
  UpdateProductDto,
  UpdateProductGradeDto,
  VisibilityDto,
} from './dto/product.dto.js';
import { ProductsService } from './products.service.js';
import { ApiDataResponse } from '../../common/swagger/api-response.decorators.js';
import { ProductCatalogResponseDto, PublicProductResponseDto } from './dto/product-response.dto.js';
import { ProductApiErrors } from './product-api.decorator.js';

@ApiTags('Danh mục sản phẩm') @Controller('categories')
@ProductApiErrors()
export class CategoriesController {
  constructor(private readonly service: ProductsService) {}
  @Public() @Get() @ApiOperation({ summary: 'Xem các danh mục có sản phẩm đang bán' }) list() { return this.service.listCategories(); }
}

@ApiTags('Danh mục nhà cung cấp') @ApiBearerAuth() @Roles(UserRole.VENDOR) @Controller('vendor/categories')
@ProductApiErrors()
export class VendorCategoriesController {
  constructor(private readonly service: ProductsService) {}
  @Get() @ApiOperation({ summary: 'Xem danh mục đang hoạt động để đăng bán' }) list() { return this.service.listVendorCategories(); }
}

@ApiTags('Phân cấp nông sản') @Controller('commodities')
@ProductApiErrors()
export class CommoditiesController {
  constructor(private readonly service: ProductsService) {}
  @Public() @Get() @ApiQuery({ name: 'categoryId', required: false }) @ApiOperation({ summary: 'Tra cứu loại nông sản chuẩn theo danh mục' }) list(@Query('categoryId') categoryId?: string) { return this.service.listCommodities(categoryId); }
  @Public() @Get(':id/varieties') @ApiOperation({ summary: 'Tra cứu giống theo loại nông sản' }) varieties(@Param('id') id: string) { return this.service.listVarieties(id); }
}

@ApiTags('Phân cấp nông sản') @Controller('product-grades')
@ProductApiErrors()
export class ProductGradesController {
  constructor(private readonly service: ProductsService) {}
  @Public() @Get() @ApiOperation({ summary: 'Danh sách phẩm cấp nông sản đang hoạt động' }) list() { return this.service.listGrades(); }
}

@ApiTags('Khu vực thị trường') @Controller('market-regions')
@ProductApiErrors()
export class MarketRegionsController {
  constructor(private readonly service: ProductsService) {}
  @Public() @Get() @ApiOperation({ summary: 'Danh sách 3 khu vực thị trường và tỉnh/thành' }) list() { return this.service.listMarketRegions(); }
}

@ApiTags('Kho hàng nhà cung cấp') @ApiBearerAuth() @Roles(UserRole.VENDOR) @Controller('vendor/warehouses')
@ProductApiErrors()
export class VendorWarehousesController {
  constructor(private readonly service: ProductsService) {}
  @Get() @ApiOperation({ summary: 'Danh sách kho hàng thuộc nhà cung cấp hiện tại' }) list(@CurrentUser() u: AuthenticatedUser) { return this.service.listVendorWarehouses(u.id); }
}

@ApiTags('Quản trị danh mục') @ApiBearerAuth() @Roles(UserRole.ADMIN) @Controller('admin/categories')
@ProductApiErrors()
export class AdminCategoriesController {
  constructor(private readonly service: ProductsService) {}
  @Get() @ApiOperation({ summary: 'Quản trị viên xem toàn bộ danh mục (kể cả đã tắt) kèm thống kê' }) list(@CurrentUser() u: AuthenticatedUser) { return this.service.adminListCategories(u.id); }
  @Post() @ApiOperation({ summary: 'Quản trị viên tạo danh mục' }) create(@CurrentUser() u: AuthenticatedUser, @Body() dto: CreateCategoryDto) { return this.service.createCategory(dto, u.id); }
  @Patch(':categoryId') @ApiOperation({ summary: 'Quản trị viên cập nhật danh mục' }) update(@CurrentUser() u: AuthenticatedUser, @Param('categoryId') id: string, @Body() dto: UpdateCategoryDto) { return this.service.updateCategory(id, dto, u.id); }
}

@ApiTags('Quản trị phân cấp nông sản') @ApiBearerAuth() @Roles(UserRole.ADMIN) @Controller('admin/commodities')
@ProductApiErrors()
export class AdminCommoditiesController {
  constructor(private readonly service: ProductsService) {}
  @Get() @ApiQuery({ name: 'categoryId', required: false }) @ApiOperation({ summary: 'Quản trị viên liệt kê loại nông sản (gồm cả đang tắt)' }) list(@CurrentUser() u: AuthenticatedUser, @Query('categoryId') categoryId?: string) { return this.service.adminListCommodities(u.id, categoryId); }
  @Post() @ApiOperation({ summary: 'Quản trị viên tạo loại nông sản chuẩn' }) create(@CurrentUser() u: AuthenticatedUser, @Body() dto: CreateCommodityDto) { return this.service.createCommodity(dto, u.id); }
  @Patch(':id') @ApiOperation({ summary: 'Quản trị viên cập nhật / bật tắt loại nông sản' }) update(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string, @Body() dto: UpdateCommodityDto) { return this.service.updateCommodity(id, dto, u.id); }
}

@ApiTags('Quản trị phân cấp nông sản') @ApiBearerAuth() @Roles(UserRole.ADMIN) @Controller('admin/commodity-varieties')
@ProductApiErrors()
export class AdminCommodityVarietiesController {
  constructor(private readonly service: ProductsService) {}
  @Get() @ApiQuery({ name: 'commodityId', required: false }) @ApiOperation({ summary: 'Quản trị viên liệt kê giống nông sản' }) list(@CurrentUser() u: AuthenticatedUser, @Query('commodityId') commodityId?: string) { return this.service.adminListVarieties(u.id, commodityId); }
  @Post() @ApiOperation({ summary: 'Quản trị viên tạo giống nông sản' }) create(@CurrentUser() u: AuthenticatedUser, @Body() dto: CreateCommodityVarietyDto) { return this.service.createVariety(dto, u.id); }
  @Patch(':id') @ApiOperation({ summary: 'Quản trị viên cập nhật / bật tắt giống nông sản' }) update(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string, @Body() dto: UpdateCommodityVarietyDto) { return this.service.updateVariety(id, dto, u.id); }
}

@ApiTags('Quản trị phân cấp nông sản') @ApiBearerAuth() @Roles(UserRole.ADMIN) @Controller('admin/product-grades')
@ProductApiErrors()
export class AdminProductGradesController {
  constructor(private readonly service: ProductsService) {}
  @Get() @ApiOperation({ summary: 'Quản trị viên liệt kê phẩm cấp nông sản' }) list(@CurrentUser() u: AuthenticatedUser) { return this.service.adminListGrades(u.id); }
  @Post() @ApiOperation({ summary: 'Quản trị viên tạo phẩm cấp' }) create(@CurrentUser() u: AuthenticatedUser, @Body() dto: CreateProductGradeDto) { return this.service.createGrade(dto, u.id); }
  @Patch(':id') @ApiOperation({ summary: 'Quản trị viên cập nhật / bật tắt phẩm cấp' }) update(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string, @Body() dto: UpdateProductGradeDto) { return this.service.updateGrade(id, dto, u.id); }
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
  @Get(':productId/review-images/:imageId')
  async reviewImage(@Param('productId') id: string, @Param('imageId') imageId: string, @Res() res: Response) {
    const file = await this.service.reviewImage(id, imageId);
    res.set('Cache-Control', 'private, no-store').type(file.mimeType).send(file.data);
  }
  @Get(':productId') @ApiOperation({ summary: 'Xem toàn bộ revision và lịch sử xét duyệt' }) detail(@Param('productId') id: string) { return this.service.adminDetail(id); }
  @Post(':productId/decision') @ApiOperation({ summary: 'Phê duyệt, yêu cầu sửa hoặc từ chối revision' }) decision(@CurrentUser() u: AuthenticatedUser, @Param('productId') id: string, @Body() d: ProductDecisionDto) { return this.service.decide(u.id, id, d); }
}

@ApiTags('Danh mục hàng hóa công khai') @Controller('products')
@ProductApiErrors()
export class PublicProductsController {
  constructor(private readonly service: ProductsService) {}
  @ApiDataResponse(ProductCatalogResponseDto, 200, 'Danh sách sản phẩm đã duyệt và thông tin phân trang')
  @Public() @Get() @ApiOperation({ summary: 'Tìm kiếm sản phẩm đã duyệt của nhà cung cấp đủ điều kiện' }) list(@Query() q: PageQueryDto) { return this.service.catalog(q); }
  @Public() @Get('catalog/filters')
  filters() { return this.service.catalogFilters(); }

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
