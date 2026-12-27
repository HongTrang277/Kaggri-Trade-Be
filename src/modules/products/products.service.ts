import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SalesPaymentPolicyService } from '../debt-core/sales-payment-policy.service.js';
import { randomBytes } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { AccountStatus, PriceSourceType, ProductReviewDecision, ProductRevisionStatus, ProductVisibility, SaleUnit, VendorAgreementStatus, VendorApplicationStatus } from '../../generated/prisma/enums.js';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-code.js';
import { PrismaService } from '../../database/prisma.service.js';
import { detectAllowedFile, sha256, validateDetectedFileContent } from '../../storage/file-validation.js';
import { FILE_STORAGE, type FileStorageService } from '../../storage/file-storage.service.js';
import { VendorEligibilityService } from '../vendor-eligibility/vendor-eligibility.service.js';
import { type PriceTier, priceTiersOf } from './price-tiers.js';
import type {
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
} from './dto/product.dto.js';

const editable: ProductRevisionStatus[] = [ProductRevisionStatus.DRAFT, ProductRevisionStatus.NEEDS_CHANGES];
const indivisible: SaleUnit[] = [SaleUnit.BAG, SaleUnit.BOX, SaleUnit.BUNCH, SaleUnit.PIECE];

const revisionTaxonomyInclude = {
  category: true,
  commodity: true,
  commodityVariety: true,
  productGrade: true,
  originProvinceRef: { include: { region: true } },
  warehouse: { include: { province: true } },
};

@Injectable()
export class ProductsService {
  private readonly maxImageBytes: number;
  constructor(
    private readonly prisma: PrismaService,
    private readonly eligibility: VendorEligibilityService,
    config: ConfigService,
    @Inject(FILE_STORAGE) private readonly storage: FileStorageService,
    private readonly paymentPolicies: SalesPaymentPolicyService,
  ) {
    this.maxImageBytes = Number(config.get<string>('MAX_PRODUCT_IMAGE_MB') ?? '5') * 1024 * 1024;
  }

  // =========================================================================
  // PUBLIC & VENDOR TAXONOMY / GEOGRAPHY READ APIS
  // =========================================================================

  listCategories() {
    return this.prisma.category.findMany({
      where: {
        isActive: true,
        revisions: { some: { publishedBy: { is: this.publicWhere() } } },
      },
      orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }],
    });
  }

  listVendorCategories() {
    return this.prisma.category.findMany({ where: { isActive: true }, orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }] });
  }

  listCommodities(categoryId?: string) {
    return this.prisma.commodity.findMany({
      where: { isActive: true, category: { isActive: true }, ...(categoryId ? { categoryId } : {}) },
      orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }],
      include: { category: { select: { id: true, name: true, slug: true } }, _count: { select: { varieties: { where: { isActive: true } } } } },
    });
  }

  async listVarieties(commodityId: string) {
    const commodity = await this.prisma.commodity.findFirst({ where: { id: commodityId, isActive: true } });
    if (!commodity) this.fail(ErrorCode.RESOURCE_NOT_FOUND, 'Commodity not found or inactive', HttpStatus.NOT_FOUND);
    return this.prisma.commodityVariety.findMany({
      where: { commodityId, isActive: true },
      orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }],
    });
  }

  listGrades() {
    return this.prisma.productGrade.findMany({ where: { isActive: true }, orderBy: [{ rankOrder: 'asc' }, { name: 'asc' }] });
  }

  listMarketRegions() {
    return this.prisma.marketRegion.findMany({
      where: { isActive: true },
      orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }],
      include: { provinces: { where: { isActive: true }, orderBy: { name: 'asc' } } },
    });
  }

  async listVendorWarehouses(userId: string) {
    const vendor = await this.vendor(userId);
    return this.prisma.vendorWarehouse.findMany({
      where: { vendorId: vendor.id, isActive: true },
      orderBy: [{ isPrimary: 'desc' }, { name: 'asc' }],
      include: { province: { include: { region: true } } },
    });
  }

  // =========================================================================
  // ADMIN TAXONOMY MANAGEMENT APIS (RBAC ENFORCED)
  // =========================================================================

  async adminListCategories(adminId: string) {
    await this.assertAdmin(adminId);
    const categories = await this.prisma.category.findMany({
      orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { commodities: true } } },
    });
    const revStats = await this.prisma.productRevision.findMany({
      where: { publishedBy: { isNot: null } },
      select: { categoryId: true, productId: true, product: { select: { vendorId: true } } },
    });
    const prodByCat = new Map<string, Set<string>>();
    const vendorByCat = new Map<string, Set<string>>();
    for (const r of revStats) {
      if (!prodByCat.has(r.categoryId)) prodByCat.set(r.categoryId, new Set());
      if (!vendorByCat.has(r.categoryId)) vendorByCat.set(r.categoryId, new Set());
      prodByCat.get(r.categoryId)!.add(r.productId);
      vendorByCat.get(r.categoryId)!.add(r.product.vendorId);
    }
    return categories.map((c) => ({
      ...c,
      commodityCount: c._count.commodities,
      productCount: prodByCat.get(c.id)?.size ?? 0,
      vendorCount: vendorByCat.get(c.id)?.size ?? 0,
    }));
  }

  async createCategory(dto: CreateCategoryDto, adminId: string) {
    await this.assertAdmin(adminId);
    const name = this.categoryName(dto.name);
    try { return await this.prisma.category.create({ data: { ...dto, name, slug: this.slug(dto.slug) } }); }
    catch (error) { this.rethrowCategoryWriteError(error); }
  }

  async updateCategory(id: string, dto: UpdateCategoryDto, adminId: string) {
    await this.assertAdmin(adminId);
    await this.category(id, false);
    const name = dto.name === undefined ? undefined : this.categoryName(dto.name);
    try {
      return await this.prisma.category.update({
        where: { id }, data: { ...dto, ...(name !== undefined ? { name } : {}), ...(dto.slug ? { slug: this.slug(dto.slug) } : {}) },
      });
    } catch (error) { this.rethrowCategoryWriteError(error); }
  }

  private categoryName(value: string): string {
    const name = typeof value === 'string' ? value.trim().normalize('NFC') : '';
    if (!name) throw new AppException(ErrorCode.VALIDATION_ERROR, 'Tên danh mục không được để trống', HttpStatus.BAD_REQUEST);
    return name;
  }

  private rethrowCategoryWriteError(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new AppException(ErrorCode.CONFLICT, 'Tên hoặc đường dẫn danh mục đã tồn tại', HttpStatus.CONFLICT);
    }
    throw error;
  }

  async adminListCommodities(adminId: string, categoryId?: string) {
    await this.assertAdmin(adminId);
    const commodities = await this.prisma.commodity.findMany({
      ...(categoryId ? { where: { categoryId } } : {}),
      orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }],
      include: {
        category: { select: { id: true, name: true, slug: true, isActive: true } },
        _count: { select: { varieties: true } },
      },
    });
    const revStats = await this.prisma.productRevision.findMany({
      where: { commodityId: { not: null }, publishedBy: { isNot: null } },
      select: { commodityId: true, productId: true, product: { select: { vendorId: true } } },
    });
    const prodByCmd = new Map<string, Set<string>>();
    const vendorByCmd = new Map<string, Set<string>>();
    for (const r of revStats) {
      if (!r.commodityId) continue;
      if (!prodByCmd.has(r.commodityId)) prodByCmd.set(r.commodityId, new Set());
      if (!vendorByCmd.has(r.commodityId)) vendorByCmd.set(r.commodityId, new Set());
      prodByCmd.get(r.commodityId)!.add(r.productId);
      vendorByCmd.get(r.commodityId)!.add(r.product.vendorId);
    }
    return commodities.map((c) => ({
      ...c,
      varietyCount: c._count.varieties,
      productCount: prodByCmd.get(c.id)?.size ?? 0,
      vendorCount: vendorByCmd.get(c.id)?.size ?? 0,
    }));
  }

  async createCommodity(dto: CreateCommodityDto, adminId: string) {
    await this.assertAdmin(adminId);
    await this.category(dto.categoryId, false);
    try {
      return await this.prisma.commodity.create({
        data: { ...dto, code: dto.code.trim().toUpperCase(), slug: this.slug(dto.slug) },
        include: { category: { select: { id: true, name: true, slug: true } } },
      });
    } catch {
      throw new AppException(ErrorCode.CONFLICT, 'Commodity code or slug already exists', HttpStatus.CONFLICT);
    }
  }

  async updateCommodity(id: string, dto: UpdateCommodityDto, adminId: string) {
    await this.assertAdmin(adminId);
    const existing = await this.prisma.commodity.findUnique({ where: { id } });
    if (!existing) this.fail(ErrorCode.RESOURCE_NOT_FOUND, 'Commodity not found', HttpStatus.NOT_FOUND);
    if (dto.categoryId && dto.categoryId !== existing.categoryId) {
      await this.category(dto.categoryId, false);
      const inUse = await this.prisma.productRevision.count({ where: { commodityId: id } });
      if (inUse > 0) this.fail(ErrorCode.CONFLICT, 'Cannot reassign category of a commodity already linked to products', HttpStatus.CONFLICT);
    }
    try {
      return await this.prisma.commodity.update({
        where: { id },
        data: {
          ...dto,
          ...(dto.code ? { code: dto.code.trim().toUpperCase() } : {}),
          ...(dto.slug ? { slug: this.slug(dto.slug) } : {}),
        },
        include: { category: { select: { id: true, name: true, slug: true } } },
      });
    } catch {
      throw new AppException(ErrorCode.CONFLICT, 'Commodity code or slug already exists', HttpStatus.CONFLICT);
    }
  }

  async adminListVarieties(adminId: string, commodityId?: string) {
    await this.assertAdmin(adminId);
    const varieties = await this.prisma.commodityVariety.findMany({
      ...(commodityId ? { where: { commodityId } } : {}),
      orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }],
      include: { commodity: { select: { id: true, name: true, code: true, categoryId: true, isActive: true } } },
    });
    const revStats = await this.prisma.productRevision.findMany({
      where: { varietyId: { not: null }, publishedBy: { isNot: null } },
      select: { varietyId: true, productId: true, product: { select: { vendorId: true } } },
    });
    const prodByVar = new Map<string, Set<string>>();
    const vendorByVar = new Map<string, Set<string>>();
    for (const r of revStats) {
      if (!r.varietyId) continue;
      if (!prodByVar.has(r.varietyId)) prodByVar.set(r.varietyId, new Set());
      if (!vendorByVar.has(r.varietyId)) vendorByVar.set(r.varietyId, new Set());
      prodByVar.get(r.varietyId)!.add(r.productId);
      vendorByVar.get(r.varietyId)!.add(r.product.vendorId);
    }
    return varieties.map((v) => ({
      ...v,
      productCount: prodByVar.get(v.id)?.size ?? 0,
      vendorCount: vendorByVar.get(v.id)?.size ?? 0,
    }));
  }

  async createVariety(dto: CreateCommodityVarietyDto, adminId: string) {
    await this.assertAdmin(adminId);
    const commodity = await this.prisma.commodity.findUnique({ where: { id: dto.commodityId } });
    if (!commodity) this.fail(ErrorCode.RESOURCE_NOT_FOUND, 'Commodity not found', HttpStatus.NOT_FOUND);
    try {
      return await this.prisma.commodityVariety.create({
        data: { ...dto, code: dto.code.trim().toUpperCase(), slug: this.slug(dto.slug) },
        include: { commodity: { select: { id: true, name: true, code: true } } },
      });
    } catch {
      throw new AppException(ErrorCode.CONFLICT, 'Variety code or slug already exists', HttpStatus.CONFLICT);
    }
  }

  async updateVariety(id: string, dto: UpdateCommodityVarietyDto, adminId: string) {
    await this.assertAdmin(adminId);
    const existing = await this.prisma.commodityVariety.findUnique({ where: { id } });
    if (!existing) this.fail(ErrorCode.RESOURCE_NOT_FOUND, 'Commodity variety not found', HttpStatus.NOT_FOUND);
    if (dto.commodityId && dto.commodityId !== existing.commodityId) {
      const targetCommodity = await this.prisma.commodity.findUnique({ where: { id: dto.commodityId } });
      if (!targetCommodity) this.fail(ErrorCode.RESOURCE_NOT_FOUND, 'Target commodity not found', HttpStatus.NOT_FOUND);
      const inUse = await this.prisma.productRevision.count({ where: { varietyId: id } });
      if (inUse > 0) this.fail(ErrorCode.CONFLICT, 'Cannot reassign commodity of a variety already linked to products', HttpStatus.CONFLICT);
    }
    try {
      return await this.prisma.commodityVariety.update({
        where: { id },
        data: {
          ...dto,
          ...(dto.code ? { code: dto.code.trim().toUpperCase() } : {}),
          ...(dto.slug ? { slug: this.slug(dto.slug) } : {}),
        },
        include: { commodity: { select: { id: true, name: true, code: true } } },
      });
    } catch {
      throw new AppException(ErrorCode.CONFLICT, 'Variety code or slug already exists', HttpStatus.CONFLICT);
    }
  }

  async adminListGrades(adminId: string) {
    await this.assertAdmin(adminId);
    const grades = await this.prisma.productGrade.findMany({ orderBy: [{ rankOrder: 'asc' }, { name: 'asc' }] });
    const revStats = await this.prisma.productRevision.findMany({
      where: { gradeId: { not: null }, publishedBy: { isNot: null } },
      select: { gradeId: true, productId: true },
    });
    const prodByGrade = new Map<string, Set<string>>();
    for (const r of revStats) {
      if (!r.gradeId) continue;
      if (!prodByGrade.has(r.gradeId)) prodByGrade.set(r.gradeId, new Set());
      prodByGrade.get(r.gradeId)!.add(r.productId);
    }
    return grades.map((g) => ({ ...g, productCount: prodByGrade.get(g.id)?.size ?? 0 }));
  }

  async createGrade(dto: CreateProductGradeDto, adminId: string) {
    await this.assertAdmin(adminId);
    try {
      return await this.prisma.productGrade.create({ data: { ...dto, code: dto.code.trim().toUpperCase() } });
    } catch {
      throw new AppException(ErrorCode.CONFLICT, 'Product grade code already exists', HttpStatus.CONFLICT);
    }
  }

  async updateGrade(id: string, dto: UpdateProductGradeDto, adminId: string) {
    await this.assertAdmin(adminId);
    const existing = await this.prisma.productGrade.findUnique({ where: { id } });
    if (!existing) this.fail(ErrorCode.RESOURCE_NOT_FOUND, 'Product grade not found', HttpStatus.NOT_FOUND);
    try {
      return await this.prisma.productGrade.update({
        where: { id },
        data: { ...dto, ...(dto.code ? { code: dto.code.trim().toUpperCase() } : {}) },
      });
    } catch {
      throw new AppException(ErrorCode.CONFLICT, 'Product grade code already exists', HttpStatus.CONFLICT);
    }
  }

  // =========================================================================
  // VENDOR PRODUCT LIFECYCLE
  // =========================================================================

  async createProduct(userId: string, dto: ProductContentDto) {
    await this.eligibility.assertCanSell(userId);
    this.validateContent(dto);
    const vendor = await this.vendor(userId);
    await this.category(dto.categoryId, true);
    const normalized = await this.validateAndEnrichTaxonomy(dto, vendor.id, { requireActive: true, requireCommodity: false });
    const token = randomBytes(5).toString('hex').toUpperCase();
    return this.prisma.$transaction(async tx => {
      const product = await tx.product.create({ data: { vendorId: vendor.id, sku: `KGR-${token}`, slug: `${this.slug(dto.name)}-${token.toLowerCase()}` } });
      const revision = await tx.productRevision.create({ data: { productId: product.id, revisionNumber: 1, ...normalized } as any });
      const inventory = await tx.productInventory.create({ data: { productId: product.id } });
      return { ...product, editableRevision: revision, inventory };
    });
  }

  async listOwn(userId: string, query: PageQueryDto) {
    const vendor = await this.vendor(userId); const skip = (query.page - 1) * query.limit;
    const where: any = {
      vendorId: vendor.id,
      ...(query.visibility ? { visibility: query.visibility } : {}),
      revisions: {
        some: {
          ...(query.search ? { name: { contains: query.search, mode: 'insensitive' } } : {}),
          ...(query.categoryId ? { categoryId: query.categoryId } : {}),
          ...(query.commodityId ? { commodityId: query.commodityId } : {}),
          ...(query.reviewStatus ? { status: query.reviewStatus } : {}),
        },
      },
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.product.findMany({
        where, skip, take: query.limit, orderBy: { createdAt: 'desc' },
        include: {
          publishedRevision: { include: { images: true, ...revisionTaxonomyInclude } },
          revisions: { orderBy: { revisionNumber: 'desc' }, take: 1, include: { images: true, ...revisionTaxonomyInclude } },
          inventory: true,
        },
      }),
      this.prisma.product.count({ where }),
    ]);
    return { items, pagination: { page: query.page, limit: query.limit, total } };
  }

  async ownDetail(userId: string, id: string) {
    const product = await this.owned(userId, id);
    return product;
  }

  async updateProduct(userId: string, id: string, dto: UpdateProductDto) {
    await this.eligibility.assertCanSell(userId);
    const vendor = await this.vendor(userId);
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM products WHERE id = ${id}::uuid FOR UPDATE`;
      const product = await tx.product.findFirst({ where: { id, vendor: { userId } }, include: { publishedRevision: { include: { images: true } }, revisions: { include: { images: true }, orderBy: { revisionNumber: 'desc' } } } });
      if (!product) this.notFound();
      if (dto.categoryId) await this.category(dto.categoryId, true);
      let revision = product.revisions.find((r: any) => editable.includes(r.status));
      if (!revision) {
        if (product.revisions.some((r: any) => r.status === ProductRevisionStatus.PENDING_REVIEW)) this.fail(ErrorCode.PRODUCT_NOT_EDITABLE, 'A revision is already pending review', HttpStatus.CONFLICT);
        const source = product.revisions[0] ?? product.publishedRevision;
        if (!source) this.fail(ErrorCode.PRODUCT_NOT_EDITABLE, 'No editable revision', HttpStatus.CONFLICT);
        const created = await tx.productRevision.create({ data: this.copyRevision(source, product.id, Math.max(...product.revisions.map((r: any) => r.revisionNumber)) + 1) });
        for (const image of source.images) await tx.productImage.create({ data: { revisionId: created.id, storageKey: image.storageKey, mimeType: image.mimeType, sizeBytes: image.sizeBytes, sha256Hash: image.sha256Hash, altText: image.altText, displayOrder: image.displayOrder, isMain: image.isMain } });
        revision = { ...created, images: [] };
      }
      const merged = { ...revision, ...dto };
      if (dto.categoryId && dto.categoryId !== revision.categoryId && dto.commodityId === undefined) {
        merged.commodityId = null;
        merged.varietyId = null;
      }
      if (dto.commodityId !== undefined && dto.commodityId !== revision.commodityId && dto.varietyId === undefined) {
        merged.varietyId = null;
      }
      this.validateContent(merged);
      const enriched = await this.validateAndEnrichTaxonomy(merged, vendor.id, { requireActive: true, requireCommodity: false }, tx);
      const updateData: any = { ...dto };
      if (merged.commodityId === null) updateData.commodityId = null;
      if (merged.varietyId === null) updateData.varietyId = null;
      if (enriched.originProvince !== undefined && dto.originProvinceCode) updateData.originProvince = enriched.originProvince;
      if (enriched.grade !== undefined && dto.gradeId) updateData.grade = enriched.grade;
      if (enriched.variety !== undefined && dto.varietyId) updateData.variety = enriched.variety;
      const changed = await tx.productRevision.updateMany({ where: { id: revision.id, status: { in: editable } }, data: updateData });
      if (!changed.count) this.fail(ErrorCode.PRODUCT_REVISION_CONFLICT, 'Revision is no longer editable', HttpStatus.CONFLICT);
      return tx.productRevision.findUniqueOrThrow({ where: { id: revision.id }, include: revisionTaxonomyInclude });
    });
  }

  async submit(userId: string, id: string) {
    await this.eligibility.assertCanSell(userId);
    const product = await this.owned(userId, id);
    const revision = product.revisions.find((r: any) => editable.includes(r.status));
    if (!revision) this.fail(ErrorCode.INVALID_PRODUCT_TRANSITION, 'No editable revision to submit', HttpStatus.CONFLICT);
    await this.category(revision.categoryId, true);
    this.validateContent(revision);
    await this.validateAndEnrichTaxonomy(revision, product.vendorId, { requireActive: true, requireCommodity: true });
    const result = await this.prisma.productRevision.updateMany({ where: { id: revision.id, status: { in: editable } }, data: { status: ProductRevisionStatus.PENDING_REVIEW, submittedAt: new Date() } });
    if (result.count !== 1) this.fail(ErrorCode.PRODUCT_REVISION_CONFLICT, 'Revision was concurrently changed', HttpStatus.CONFLICT);
    return this.prisma.productRevision.findUniqueOrThrow({ where: { id: revision.id }, include: { images: true, ...revisionTaxonomyInclude } });
  }

  async uploadImage(userId: string, id: string, meta: ImageMetadataDto, file?: Express.Multer.File) {
    await this.eligibility.assertCanSell(userId); const product = await this.owned(userId, id); const revision = product.revisions.find((r: any) => editable.includes(r.status));
    if (!revision) this.fail(ErrorCode.PRODUCT_NOT_EDITABLE, 'No editable revision', HttpStatus.CONFLICT);
    if (!file?.buffer?.length || file.size > this.maxImageBytes) this.fail(ErrorCode.PRODUCT_IMAGE_INVALID, 'Missing or oversized image', HttpStatus.BAD_REQUEST);
    if (revision.images.length >= 5) this.fail(ErrorCode.PRODUCT_IMAGE_INVALID, 'Maximum 5 images per revision', HttpStatus.BAD_REQUEST);
    const detected = detectAllowedFile(file.buffer);
    if (!detected || detected.mimeType === 'application/pdf' || !(await validateDetectedFileContent(file.buffer, detected))) this.fail(ErrorCode.PRODUCT_IMAGE_INVALID, 'Only valid PNG or JPEG images are accepted', HttpStatus.BAD_REQUEST);
    const stored = await this.storage.savePrivateFile(`products/${product.id}/${revision.id}`, file.buffer, detected.extension);
    try {
      return await this.prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM product_revisions WHERE id = ${revision.id}::uuid FOR UPDATE`;
        const current = await tx.productRevision.findUniqueOrThrow({ where: { id: revision.id }, include: { _count: { select: { images: true } } } });
        if (!editable.includes(current.status) || current._count.images >= 5) this.fail(ErrorCode.PRODUCT_NOT_EDITABLE, 'Revision is locked or image limit reached', HttpStatus.CONFLICT);
        if (meta.isMain) await tx.productImage.updateMany({ where: { revisionId: revision.id }, data: { isMain: false } });
        return tx.productImage.create({ data: { revisionId: revision.id, storageKey: stored.key, mimeType: detected.mimeType, sizeBytes: stored.sizeBytes, sha256Hash: sha256(file.buffer), ...(meta.altText !== undefined ? { altText: meta.altText } : {}), displayOrder: meta.displayOrder ?? revision.images.length, isMain: meta.isMain ?? revision.images.length === 0 } as any });
      });
    } catch (e) { await this.storage.deleteTemporaryFile(stored.key); throw e; }
  }

  async updateImage(userId: string, productId: string, imageId: string, dto: ImageMetadataDto) {
    await this.eligibility.assertCanSell(userId);
    const product = await this.owned(userId, productId); const image = product.revisions.flatMap((r: any) => r.images).find((i: any) => i.id === imageId && editable.includes(i.revision.status));
    if (!image) this.fail(ErrorCode.PRODUCT_NOT_EDITABLE, 'Image is not editable', HttpStatus.CONFLICT);
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM product_revisions WHERE id = ${image.revisionId}::uuid FOR UPDATE`;
      const current = await tx.productRevision.findUniqueOrThrow({ where: { id: image.revisionId } });
      if (!editable.includes(current.status)) this.fail(ErrorCode.PRODUCT_NOT_EDITABLE, 'Revision is locked', HttpStatus.CONFLICT);
      if (dto.isMain) await tx.productImage.updateMany({ where: { revisionId: image.revisionId }, data: { isMain: false } });
      return tx.productImage.update({ where: { id: imageId }, data: dto });
    });
  }

  async deleteImage(userId: string, productId: string, imageId: string) {
    await this.eligibility.assertCanSell(userId);
    const product = await this.owned(userId, productId); const image = product.revisions.flatMap((r: any) => r.images).find((i: any) => i.id === imageId && editable.includes(i.revision.status));
    if (!image) this.fail(ErrorCode.PRODUCT_NOT_EDITABLE, 'Image is not editable', HttpStatus.CONFLICT);
    await this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM product_revisions WHERE id = ${image.revisionId}::uuid FOR UPDATE`;
      const current = await tx.productRevision.findUniqueOrThrow({ where: { id: image.revisionId } });
      if (!editable.includes(current.status)) this.fail(ErrorCode.PRODUCT_NOT_EDITABLE, 'Revision is locked', HttpStatus.CONFLICT);
      await tx.productImage.delete({ where: { id: imageId } });
    });
    return { message: 'Image removed' };
  }

  async adjustInventory(userId: string, id: string, dto: InventoryAdjustmentDto) {
    await this.eligibility.assertCanSell(userId); const product = await this.owned(userId, id);
    if (!dto.changeQuantity) this.fail(ErrorCode.INVALID_STOCK_ADJUSTMENT, 'Change quantity must not be zero', HttpStatus.BAD_REQUEST);
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await this.prisma.productInventory.findUniqueOrThrow({ where: { productId: product.id } });
      const next = new Prisma.Decimal(current.onHandQuantity).plus(dto.changeQuantity);
      const unit = product.publishedRevision?.saleUnit ?? product.revisions[0]?.saleUnit;
      if (indivisible.includes(unit) && !next.isInteger()) this.fail(ErrorCode.INVALID_STOCK_ADJUSTMENT, 'This sale unit requires whole stock quantities', HttpStatus.BAD_REQUEST);
      if (next.lessThan(current.reservedQuantity) || next.isNegative()) this.fail(ErrorCode.INVENTORY_INSUFFICIENT, 'Stock cannot be negative or below reserved quantity', HttpStatus.CONFLICT);
      const changed = await this.prisma.$transaction(async tx => {
        const updated = await tx.productInventory.updateMany({ where: { id: current.id, version: current.version }, data: { onHandQuantity: next, version: { increment: 1 } } });
        if (!updated.count) return null;
        await tx.inventoryAdjustment.create({ data: { inventoryId: current.id, actorUserId: userId, changeQuantity: dto.changeQuantity, previousQuantity: current.onHandQuantity, newQuantity: next, reason: dto.reason } });
        return tx.productInventory.findUniqueOrThrow({ where: { id: current.id } });
      });
      if (changed) return this.inventoryView(changed, product);
    }
    this.fail(ErrorCode.INVENTORY_CONFLICT, 'Inventory was concurrently updated; retry', HttpStatus.CONFLICT);
  }

  async inventory(userId: string, id: string) { const p = await this.owned(userId, id); return this.inventoryView(p.inventory!, p); }
  async revisions(userId: string, id: string) { return (await this.owned(userId, id)).revisions; }

  async visibility(userId: string, id: string, visibility: ProductVisibility) {
    await this.eligibility.assertCanSell(userId); const product = await this.owned(userId, id);
    if (visibility === ProductVisibility.ACTIVE && !product.publishedRevisionId) this.fail(ErrorCode.INVALID_PRODUCT_TRANSITION, 'Only an approved product can be activated', HttpStatus.CONFLICT);
    if (visibility === ProductVisibility.ACTIVE && product.visibility !== ProductVisibility.ACTIVE) {
      await this.paymentPolicies.assertStorePolicyConfigured(product.vendorId);
    }
    return this.prisma.product.update({ where: { id }, data: { visibility } });
  }

  async inventoryHistory(userId: string, id: string) { const p = await this.owned(userId, id); return this.prisma.inventoryAdjustment.findMany({ where: { inventoryId: p.inventory!.id }, orderBy: { createdAt: 'desc' } }); }
  async preorder(userId: string, id: string, dto: PreorderDto) { await this.eligibility.assertCanSell(userId); await this.owned(userId, id); if (dto.preorderEnabled && !dto.preorderLeadDays) this.fail(ErrorCode.INVALID_PRODUCT_DATA, 'Preorder lead days is required', HttpStatus.BAD_REQUEST); return this.prisma.product.update({ where: { id }, data: { preorderEnabled: dto.preorderEnabled, preorderLeadDays: dto.preorderEnabled ? dto.preorderLeadDays! : null } }); }

  // =========================================================================
  // ADMIN PRODUCT MODERATION
  // =========================================================================

  async adminList(query: PageQueryDto, adminId: string) {
    await this.assertAdmin(adminId);
    const where: any = {
      ...(query.vendorId ? { vendorId: query.vendorId } : {}),
      ...(query.visibility ? { visibility: query.visibility } : {}),
      revisions: {
        some: {
          ...(query.search ? { name: { contains: query.search, mode: 'insensitive' } } : {}),
          ...(query.categoryId ? { categoryId: query.categoryId } : {}),
          ...(query.commodityId ? { commodityId: query.commodityId } : {}),
          ...(query.reviewStatus ? { status: query.reviewStatus } : {}),
        },
      },
    };
    if (query.submittedFrom || query.submittedTo) where.revisions.some.submittedAt = { ...(query.submittedFrom ? { gte: new Date(query.submittedFrom) } : {}), ...(query.submittedTo ? { lte: new Date(query.submittedTo) } : {}) };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.product.findMany({
        where, skip: (query.page - 1) * query.limit, take: query.limit, orderBy: { createdAt: 'desc' },
        include: {
          vendor: { select: { displayName: true } },
          publishedRevision: { include: revisionTaxonomyInclude },
          revisions: { orderBy: { revisionNumber: 'desc' }, take: 1, include: { images: true, ...revisionTaxonomyInclude } },
        },
      }),
      this.prisma.product.count({ where }),
    ]);
    return { items, pagination: { page: query.page, limit: query.limit, total } };
  }

  adminDetail(id: string) {
    return this.prisma.product.findUnique({
      where: { id },
      include: {
        vendor: { include: { user: { select: { accountStatus: true } } } },
        publishedRevision: { include: { images: true, ...revisionTaxonomyInclude } },
        revisions: { include: { images: true, ...revisionTaxonomyInclude }, orderBy: { revisionNumber: 'desc' } },
        reviews: { orderBy: { createdAt: 'desc' } },
        inventory: true,
      },
    }).then((p: any) => p ?? this.notFound());
  }

  async decide(adminId: string, id: string, dto: ProductDecisionDto) {
    await this.assertAdmin(adminId);
    if (dto.decision !== ProductReviewDecision.APPROVE && !dto.reason?.trim()) this.fail(ErrorCode.VALIDATION_ERROR, 'Reason is required', HttpStatus.BAD_REQUEST);
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM products WHERE id = ${id}::uuid FOR UPDATE`;
      const revision = await tx.productRevision.findFirst({ where: { id: dto.revisionId, productId: id, status: ProductRevisionStatus.PENDING_REVIEW } });
      if (!revision) this.fail(ErrorCode.PRODUCT_REVISION_CONFLICT, 'Pending revision not found or already reviewed', HttpStatus.CONFLICT);
      const latest = await tx.productRevision.findFirst({ where: { productId: id }, orderBy: { revisionNumber: 'desc' } });
      if (latest?.id !== revision.id) this.fail(ErrorCode.PRODUCT_REVISION_CONFLICT, 'Cannot review a stale revision', HttpStatus.CONFLICT);
      if (dto.decision === ProductReviewDecision.APPROVE) {
        const product = await tx.product.findUniqueOrThrow({ where: { id }, include: { vendor: true, inventory: true } });
        await this.eligibility.assertCanSell(product.vendor.userId);
        if (!product.publishedRevisionId) await this.paymentPolicies.assertStorePolicyConfigured(product.vendorId, tx);
        await this.category(revision.categoryId, true);
        if (revision.commodityId) {
          await this.validateAndEnrichTaxonomy(revision, product.vendorId, { requireActive: true, requireCommodity: false }, tx);
        }
        if (product.inventory && indivisible.includes(revision.saleUnit) && !product.inventory.onHandQuantity.isInteger()) this.fail(ErrorCode.INVALID_PRODUCT_DATA, 'Stock must be whole for the proposed sale unit', HttpStatus.CONFLICT);
      }
      const now = new Date();
      const status = dto.decision === ProductReviewDecision.APPROVE ? ProductRevisionStatus.APPROVED : dto.decision === ProductReviewDecision.NEEDS_CHANGES ? ProductRevisionStatus.NEEDS_CHANGES : ProductRevisionStatus.REJECTED;
      const changed = await tx.productRevision.updateMany({ where: { id: revision.id, status: ProductRevisionStatus.PENDING_REVIEW }, data: { status, ...(status === ProductRevisionStatus.APPROVED ? { approvedAt: now } : {}) } });
      if (!changed.count) this.fail(ErrorCode.PRODUCT_REVISION_CONFLICT, 'Revision was concurrently reviewed', HttpStatus.CONFLICT);
      await tx.productReview.create({ data: { productId: id, revisionId: revision.id, adminUserId: adminId, decision: dto.decision, ...(dto.reason !== undefined ? { reason: dto.reason } : {}) } });
      if (status === ProductRevisionStatus.APPROVED) {
        await tx.product.update({ where: { id }, data: { publishedRevisionId: revision.id } });
        if ((tx as any).productPriceHistory) {
          await (tx as any).productPriceHistory.updateMany({
            where: { productId: id, effectiveTo: null },
            data: { effectiveTo: now },
          });
          await (tx as any).productPriceHistory.create({
            data: {
              productId: id,
              revisionId: revision.id,
              unitPriceVnd: revision.unitPriceVnd,
              saleUnit: revision.saleUnit,
              effectiveFrom: now,
              sourceType: PriceSourceType.DEMO_TRANSACTION,
              sourceRef: `approval:${revision.id}`,
              reason: 'Phê duyệt phiên bản sản phẩm',
              idempotencyKey: `approval-price:${revision.id}`,
            },
          });
        }
      }
      return tx.productRevision.findUniqueOrThrow({ where: { id: revision.id }, include: { images: true, category: true } });
    });
  }

  // =========================================================================
  // PUBLIC CATALOG, HIERARCHICAL FILTERS & DETAIL
  // =========================================================================

  async catalogFilters() {
    const rows = await this.prisma.product.findMany({
      where: this.publicWhere(),
      select: {
        vendorId: true,
        vendor: { select: { displayName: true } },
        publishedRevision: {
          select: {
            originProvince: true,
            originProvinceCode: true,
            certificationClaims: true,
            categoryId: true,
            commodity: { select: { id: true, code: true, name: true, slug: true, categoryId: true, isActive: true } },
            commodityVariety: { select: { id: true, code: true, name: true, slug: true, commodityId: true, isActive: true } },
            productGrade: { select: { id: true, code: true, name: true, rankOrder: true, isActive: true } },
            originProvinceRef: { select: { code: true, name: true, regionCode: true, region: { select: { code: true, name: true, displayOrder: true } } } },
          },
        },
      },
    });
    const vendors = new Map(rows.map(row => [row.vendorId, row.vendor.displayName ?? 'Nhà cung cấp']));
    const provinces = rows.flatMap(row => row.publishedRevision?.originProvince ? [row.publishedRevision.originProvince] : []);
    const certifications = rows.flatMap(row => this.claims(row.publishedRevision?.certificationClaims));
    const commodityMap = new Map<string, any>();
    const varietyMap = new Map<string, any>();
    const gradeMap = new Map<string, any>();
    const regionMap = new Map<string, any>();
    const provinceDetailMap = new Map<string, any>();

    for (const row of rows) {
      const r = row.publishedRevision;
      if (!r) continue;
      if (r.commodity?.isActive) commodityMap.set(r.commodity.id, { id: r.commodity.id, code: r.commodity.code, name: r.commodity.name, slug: r.commodity.slug, categoryId: r.commodity.categoryId });
      if (r.commodityVariety?.isActive) varietyMap.set(r.commodityVariety.id, { id: r.commodityVariety.id, code: r.commodityVariety.code, name: r.commodityVariety.name, slug: r.commodityVariety.slug, commodityId: r.commodityVariety.commodityId });
      if (r.productGrade?.isActive) gradeMap.set(r.productGrade.id, { id: r.productGrade.id, code: r.productGrade.code, name: r.productGrade.name, rankOrder: r.productGrade.rankOrder });
      if (r.originProvinceRef) {
        provinceDetailMap.set(r.originProvinceRef.code, { code: r.originProvinceRef.code, name: r.originProvinceRef.name, regionCode: r.originProvinceRef.regionCode });
        if (r.originProvinceRef.region) {
          regionMap.set(r.originProvinceRef.region.code, r.originProvinceRef.region);
        }
      }
    }

    return {
      vendors: Array.from(vendors, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'vi')),
      provinces: [...new Set(provinces)].sort((a, b) => a.localeCompare(b, 'vi')),
      certifications: [...new Set(certifications)].sort(),
      commodities: Array.from(commodityMap.values()).sort((a, b) => a.name.localeCompare(b.name, 'vi')),
      varieties: Array.from(varietyMap.values()).sort((a, b) => a.name.localeCompare(b.name, 'vi')),
      grades: Array.from(gradeMap.values()).sort((a, b) => a.rankOrder - b.rankOrder),
      regions: Array.from(regionMap.values()).sort((a, b) => a.displayOrder - b.displayOrder),
      provinceOptions: Array.from(provinceDetailMap.values()).sort((a, b) => a.name.localeCompare(b.name, 'vi')),
    };
  }

  private claims(value: unknown): string[] {
    if (!value || typeof value !== 'object' || !('labels' in value) || !Array.isArray(value.labels)) return [];
    return value.labels.filter((label): label is string => typeof label === 'string');
  }

  async catalog(query: PageQueryDto & any) {
    const revExtra: any = {
      ...(query.categoryId ? { categoryId: query.categoryId } : {}),
      ...(query.commodityId ? { commodityId: query.commodityId } : {}),
      ...(query.varietyId ? { varietyId: query.varietyId } : {}),
      ...(query.gradeId ? { gradeId: query.gradeId } : {}),
      ...(query.originProvinceCode ? { originProvinceCode: query.originProvinceCode } : {}),
      ...(query.regionCode ? { originProvinceRef: { is: { regionCode: query.regionCode } } } : {}),
      ...(query.certification ? { certificationClaims: { path: ['labels'], array_contains: [query.certification] } } : {}),
      ...(query.province ? { originProvince: { equals: query.province, mode: 'insensitive' } } : {}),
      ...(query.minPrice !== undefined || query.maxPrice !== undefined ? { unitPriceVnd: { ...(query.minPrice !== undefined ? { gte: query.minPrice } : {}), ...(query.maxPrice !== undefined ? { lte: query.maxPrice } : {}) } } : {}),
    };
    const where: any = this.publicWhere(revExtra);
    if (query.vendorId) where.vendorId = query.vendorId;
    if (query.preorderEnabled !== undefined) where.preorderEnabled = query.preorderEnabled;
    if (query.availability) {
      const field = this.prisma.productInventory.fields;
      where.inventory = { is: { onHandQuantity: query.availability === 'IN_STOCK' ? { gt: field.reservedQuantity } : { lte: field.reservedQuantity } } };
      if (query.availability !== 'IN_STOCK') where.preorderEnabled = query.availability === 'PREORDER_AVAILABLE';
    }
    const search = query.search?.trim().toLocaleLowerCase('vi');
    if (search || query.sort === 'stockDesc') {
      const candidates = await this.prisma.product.findMany({
        where, orderBy: { id: 'asc' },
        select: {
          id: true,
          publishedRevision: {
            select: {
              name: true,
              commodity: { select: { name: true } },
              commodityVariety: { select: { name: true } },
            },
          },
          inventory: { select: { onHandQuantity: true, reservedQuantity: true } },
        },
      });
      const matched = candidates.filter(row => {
        if (!search) return true;
        const fields = [
          row.publishedRevision?.name,
          row.publishedRevision?.commodity?.name,
          row.publishedRevision?.commodityVariety?.name,
        ];
        return fields.some((f) => f && (' ' + f.toLocaleLowerCase('vi')).includes(' ' + search) || f?.toLocaleLowerCase('vi').includes(search));
      });
      if (query.sort === 'stockDesc') {
        const available = (row: typeof matched[number]) => Number(row.inventory?.onHandQuantity ?? 0) - Number(row.inventory?.reservedQuantity ?? 0);
        matched.sort((a, b) => available(b) - available(a));
        const start = (query.page - 1) * query.limit;
        const ids = matched.slice(start, start + query.limit).map(row => row.id);
        const products = await this.prisma.product.findMany({ where: { ...where, id: { in: ids } }, include: this.publicInclude() });
        products.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
        return { items: products.map(row => this.publicView(row)), pagination: { page: query.page, limit: query.limit, total: matched.length, pages: Math.ceil(matched.length / query.limit) } };
      }
      where.id = { in: matched.map(row => row.id) };
    }
    const orderBy: any = query.sort === 'priceAsc' || query.sort === 'priceDesc' ? [{ publishedRevision: { unitPriceVnd: query.sort === 'priceAsc' ? 'asc' : 'desc' } }, { id: 'asc' }] : [{ createdAt: 'desc' }, { id: 'asc' }];
    const [products, total] = await this.prisma.$transaction([
      this.prisma.product.findMany({ where, skip: (query.page - 1) * query.limit, take: query.limit, orderBy, include: this.publicInclude() }),
      this.prisma.product.count({ where }),
    ]);
    return { items: products.map(p => this.publicView(p)), pagination: { page: query.page, limit: query.limit, total, pages: Math.ceil(total / query.limit) } };
  }

  async publicDetail(slug: string) {
    const product = await this.prisma.product.findFirst({ where: { slug, ...this.publicWhere() }, include: this.publicInclude() });
    if (!product) this.notFound();
    const priceHistory = (this.prisma as any).productPriceHistory
      ? await this.prisma.productPriceHistory.findMany({
          where: { productId: product.id },
          orderBy: { effectiveFrom: 'desc' },
          take: 12,
          select: { id: true, unitPriceVnd: true, saleUnit: true, effectiveFrom: true, effectiveTo: true, sourceType: true },
        })
      : [];
    return {
      ...this.publicView(product),
      priceHistory,
      publicPaymentPolicy: await this.paymentPolicies.getPublicProductPaymentPolicy(product.id),
    };
  }

  async reviewImage(productId: string, imageId: string) {
    const image = await this.prisma.productImage.findFirst({
      where: { id: imageId, revision: { productId, status: ProductRevisionStatus.PENDING_REVIEW } },
    });
    if (!image || /^https?:/.test(image.storageKey)) this.notFound();
    return { data: await this.storage.readPrivateFile(image.storageKey), mimeType: image.mimeType };
  }

  async publicImage(productId: string, imageId: string) {
    const p: any = await this.prisma.product.findFirst({ where: { id: productId, ...this.publicWhere() }, select: { publishedRevision: { select: { images: { where: { id: imageId } } } } } });
    const image = p?.publishedRevision?.images[0];
    if (!image) this.notFound();
    if (image.storageKey && (image.storageKey.startsWith('http://') || image.storageKey.startsWith('https://'))) {
      return { redirectUrl: image.storageKey };
    }
    return { data: await this.storage.readPrivateFile(image.storageKey), mimeType: image.mimeType };
  }

  // =========================================================================
  // INTERNAL HELPERS & TAXONOMY VALIDATION
  // =========================================================================

  private async validateAndEnrichTaxonomy(
    d: any,
    vendorId: string,
    opts: { requireActive: boolean; requireCommodity: boolean },
    txClient?: any,
  ) {
    const db = txClient ?? this.prisma;
    const out: any = { ...d };

    if (opts.requireCommodity && !d.commodityId) {
      this.fail(ErrorCode.INVALID_PRODUCT_DATA, 'Commodity classification is required before submitting for review', HttpStatus.UNPROCESSABLE_ENTITY);
    }

    if (d.commodityId) {
      if (db.commodity) {
        const commodity = await db.commodity.findFirst({ where: { id: d.commodityId, ...(opts.requireActive ? { isActive: true } : {}) } });
        if (!commodity) this.fail(ErrorCode.INVALID_PRODUCT_DATA, 'Commodity not found or inactive', HttpStatus.UNPROCESSABLE_ENTITY);
        if (commodity.categoryId !== d.categoryId) {
          this.fail(ErrorCode.INVALID_PRODUCT_DATA, 'Commodity does not belong to the selected category', HttpStatus.UNPROCESSABLE_ENTITY);
        }
      }
    }

    if (d.varietyId) {
      if (!d.commodityId) {
        this.fail(ErrorCode.INVALID_PRODUCT_DATA, 'Variety requires a parent commodity', HttpStatus.UNPROCESSABLE_ENTITY);
      }
      if (db.commodityVariety) {
        const variety = await db.commodityVariety.findFirst({ where: { id: d.varietyId, ...(opts.requireActive ? { isActive: true } : {}) } });
        if (!variety) this.fail(ErrorCode.INVALID_PRODUCT_DATA, 'Commodity variety not found or inactive', HttpStatus.UNPROCESSABLE_ENTITY);
        if (variety.commodityId !== d.commodityId) {
          this.fail(ErrorCode.INVALID_PRODUCT_DATA, 'Variety does not belong to the selected commodity', HttpStatus.UNPROCESSABLE_ENTITY);
        }
        if (!out.variety) out.variety = variety.name;
      }
    }

    if (d.gradeId && db.productGrade) {
      const grade = await db.productGrade.findFirst({ where: { id: d.gradeId, ...(opts.requireActive ? { isActive: true } : {}) } });
      if (!grade) this.fail(ErrorCode.INVALID_PRODUCT_DATA, 'Product grade not found or inactive', HttpStatus.UNPROCESSABLE_ENTITY);
      if (!out.grade) out.grade = grade.name;
    }

    if (d.originProvinceCode && db.province) {
      const prov = await db.province.findFirst({ where: { code: d.originProvinceCode, isActive: true } });
      if (!prov) this.fail(ErrorCode.INVALID_PRODUCT_DATA, 'Origin province code not found', HttpStatus.UNPROCESSABLE_ENTITY);
      if (!out.originProvince) out.originProvince = prov.name;
    }

    if (d.warehouseId && db.vendorWarehouse) {
      const wh = await db.vendorWarehouse.findFirst({ where: { id: d.warehouseId, vendorId, isActive: true } });
      if (!wh) this.fail(ErrorCode.FORBIDDEN, 'Warehouse does not belong to this vendor or is inactive', HttpStatus.FORBIDDEN);
    }

    return out;
  }

  private publicWhere(extra: any = {}) {
    const now = new Date();
    return {
      visibility: ProductVisibility.ACTIVE,
      publishedRevision: {
        is: {
          status: ProductRevisionStatus.APPROVED,
          category: { isActive: true },
          OR: [{ commodityId: null }, { commodity: { is: { isActive: true } } }],
          ...extra,
        },
      },
      vendor: {
        is: {
          user: { accountStatus: AccountStatus.ACTIVE },
          applications: { some: { status: VendorApplicationStatus.APPROVED } },
          agreements: { some: { status: VendorAgreementStatus.SIGNED, AND: [{ OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: now } }] }, { OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: now } }] }] } },
        },
      },
    };
  }

  private publicInclude(): any {
    return {
      publishedRevision: { include: { ...revisionTaxonomyInclude, images: { orderBy: { displayOrder: 'asc' } } } },
      inventory: true,
      vendor: {
        select: {
          displayName: true,
          logoUrl: true,
          coverImageUrl: true,
          applications: { where: { status: VendorApplicationStatus.APPROVED }, orderBy: { approvedAt: 'desc' }, take: 1, select: { businessType: true, province: true, businessDescription: true } },
        },
      },
    };
  }

  private publicView(p: any) {
    const r = p.publishedRevision;
    return {
      ...r,
      id: p.id,
      vendorId: p.vendorId,
      sku: p.sku,
      slug: p.slug,
      catalogItemCode: p.catalogItemCode ?? r.catalogItemCode ?? null,
      visibility: p.visibility,
      preorderEnabled: p.preorderEnabled,
      preorderLeadDays: p.preorderLeadDays,
      certificationVerified: false,
      images: r.images.map((i: any) => ({ id: i.id, altText: i.altText, displayOrder: i.displayOrder, isMain: i.isMain, url: (i.storageKey && (i.storageKey.startsWith('http://') || i.storageKey.startsWith('https://'))) ? i.storageKey : `/api/v1/products/${p.id}/images/${i.id}` })),
      inventory: this.inventoryView(p.inventory, p),
      vendor: { id: p.vendorId, displayName: p.vendor.displayName, logoUrl: p.vendor.logoUrl ?? null, coverImageUrl: p.vendor.coverImageUrl ?? null, ...(p.vendor.applications[0] ?? {}) },
    };
  }

  private inventoryView(i: any, p: any) {
    const available = Number(i.onHandQuantity) - Number(i.reservedQuantity);
    return { onHandQuantity: i.onHandQuantity, reservedQuantity: i.reservedQuantity, availableQuantity: available, availability: available > 0 ? 'IN_STOCK' : p.preorderEnabled ? 'PREORDER_AVAILABLE' : 'OUT_OF_STOCK', version: i.version };
  }

  private async vendor(userId: string) {
    const v = await this.prisma.vendorProfile.findUnique({ where: { userId } });
    if (!v) this.fail(ErrorCode.FORBIDDEN, 'Vendor profile not found', HttpStatus.FORBIDDEN);
    return v;
  }

  private async assertAdmin(id: string) {
    const admin = await this.prisma.user.findFirst({ where: { id, role: 'ADMIN', accountStatus: AccountStatus.ACTIVE }, select: { id: true } });
    if (!admin) this.fail(ErrorCode.FORBIDDEN, 'Active administrator required', HttpStatus.FORBIDDEN);
  }

  private async category(id: string, active: boolean) {
    const c = await this.prisma.category.findFirst({ where: { id, ...(active ? { isActive: true } : {}) } });
    if (!c) this.fail(ErrorCode.CATEGORY_NOT_FOUND, 'Category not found or inactive', HttpStatus.NOT_FOUND);
    return c;
  }

  private async owned(userId: string, id: string): Promise<any> {
    const p = await this.prisma.product.findFirst({
      where: { id, vendor: { userId } },
      include: {
        inventory: true,
        publishedRevision: { include: { images: true, ...revisionTaxonomyInclude } },
        revisions: { include: { images: { include: { revision: true } }, ...revisionTaxonomyInclude }, orderBy: { revisionNumber: 'desc' } },
        reviews: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!p) this.notFound();
    return p;
  }

  private validateContent(d: any) {
    if (!d.name?.trim() || !d.description?.trim() || d.unitPriceVnd < 1 || Number(d.minimumOrderQuantity) <= 0) this.fail(ErrorCode.INVALID_PRODUCT_DATA, 'Invalid product content, price or minimum quantity', HttpStatus.UNPROCESSABLE_ENTITY);
    if (indivisible.includes(d.saleUnit) && !Number.isInteger(Number(d.minimumOrderQuantity))) this.fail(ErrorCode.INVALID_PRODUCT_DATA, 'This sale unit requires a whole minimum quantity', HttpStatus.UNPROCESSABLE_ENTITY);
    this.validatePriceTiers(d);
  }

  private validatePriceTiers(d: any) {
    let previous: PriceTier = { minQuantity: Number(d.minimumOrderQuantity), unitPriceVnd: d.unitPriceVnd };
    for (const tier of priceTiersOf(d)) {
      if (tier.minQuantity <= previous.minQuantity || tier.unitPriceVnd >= previous.unitPriceVnd) this.fail(ErrorCode.INVALID_PRODUCT_DATA, 'Mỗi khung giá phải có số lượng lớn hơn và đơn giá thấp hơn khung liền trước', HttpStatus.UNPROCESSABLE_ENTITY);
      if (indivisible.includes(d.saleUnit) && !Number.isInteger(tier.minQuantity)) this.fail(ErrorCode.INVALID_PRODUCT_DATA, 'Đơn vị bán này yêu cầu số lượng của khung giá là số nguyên', HttpStatus.UNPROCESSABLE_ENTITY);
      previous = tier;
    }
  }

  private copyRevision(r: any, productId: string, revisionNumber: number): any {
    return {
      productId,
      revisionNumber,
      status: ProductRevisionStatus.DRAFT,
      categoryId: r.categoryId,
      commodityId: r.commodityId ?? null,
      varietyId: r.varietyId ?? null,
      gradeId: r.gradeId ?? null,
      originProvinceCode: r.originProvinceCode ?? null,
      warehouseId: r.warehouseId ?? null,
      catalogItemCode: r.catalogItemCode ?? null,
      processingForm: r.processingForm ?? null,
      packWeightKg: r.packWeightKg ?? null,
      name: r.name,
      description: r.description,
      originProvince: r.originProvince,
      originDistrict: r.originDistrict,
      variety: r.variety,
      grade: r.grade,
      packagingDescription: r.packagingDescription,
      storageCondition: r.storageCondition,
      shelfLifeDays: r.shelfLifeDays,
      saleUnit: r.saleUnit,
      unitPriceVnd: r.unitPriceVnd,
      priceTiers: r.priceTiers ?? undefined,
      minimumOrderQuantity: r.minimumOrderQuantity,
      certificationClaims: r.certificationClaims,
      attributes: r.attributes,
    };
  }

  private slug(v: string) {
    return v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  }

  private notFound(): never { return this.fail(ErrorCode.PRODUCT_NOT_FOUND, 'Product not found', HttpStatus.NOT_FOUND); }
  private fail(code: any, message: string, status: HttpStatus): never { throw new AppException(code, message, status); }
}
