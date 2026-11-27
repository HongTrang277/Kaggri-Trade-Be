import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SalesPaymentPolicyService } from '../debt-core/sales-payment-policy.service.js';
import { randomBytes } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { AccountStatus, ProductReviewDecision, ProductRevisionStatus, ProductVisibility, SaleUnit, VendorAgreementStatus, VendorApplicationStatus } from '../../generated/prisma/enums.js';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-code.js';
import { PrismaService } from '../../database/prisma.service.js';
import { detectAllowedFile, sha256, validateDetectedFileContent } from '../../storage/file-validation.js';
import { FILE_STORAGE, type FileStorageService } from '../../storage/file-storage.service.js';
import { VendorEligibilityService } from '../vendor-eligibility/vendor-eligibility.service.js';
import type { CreateCategoryDto, ImageMetadataDto, InventoryAdjustmentDto, PageQueryDto, PreorderDto, ProductContentDto, ProductDecisionDto, UpdateCategoryDto, UpdateProductDto } from './dto/product.dto.js';

const editable: ProductRevisionStatus[] = [ProductRevisionStatus.DRAFT, ProductRevisionStatus.NEEDS_CHANGES];
const indivisible: SaleUnit[] = [SaleUnit.BAG, SaleUnit.BOX, SaleUnit.BUNCH, SaleUnit.PIECE];

@Injectable()
export class ProductsService {
  private readonly maxImageBytes: number;
  constructor(private readonly prisma: PrismaService, private readonly eligibility: VendorEligibilityService, config: ConfigService, @Inject(FILE_STORAGE) private readonly storage: FileStorageService, private readonly paymentPolicies: SalesPaymentPolicyService) {
    this.maxImageBytes = Number(config.get<string>('MAX_PRODUCT_IMAGE_MB') ?? '5') * 1024 * 1024;
  }

  listCategories() { return this.prisma.category.findMany({ where: { isActive: true }, orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }] }); }
  async createCategory(dto: CreateCategoryDto, adminId: string) {
    await this.assertAdmin(adminId);
    try { return await this.prisma.category.create({ data: { ...dto, slug: this.slug(dto.slug) } }); }
    catch { throw new AppException(ErrorCode.CONFLICT, 'Category slug already exists', HttpStatus.CONFLICT); }
  }
  async updateCategory(id: string, dto: UpdateCategoryDto, adminId: string) {
    await this.assertAdmin(adminId);
    await this.category(id, false);
    try { return await this.prisma.category.update({ where: { id }, data: { ...dto, ...(dto.slug ? { slug: this.slug(dto.slug) } : {}) } }); }
    catch { throw new AppException(ErrorCode.CONFLICT, 'Category slug already exists', HttpStatus.CONFLICT); }
  }

  async createProduct(userId: string, dto: ProductContentDto) {
    await this.eligibility.assertCanSell(userId); this.validateContent(dto);
    const vendor = await this.vendor(userId); await this.category(dto.categoryId, true);
    const token = randomBytes(5).toString('hex').toUpperCase();
    return this.prisma.$transaction(async tx => {
      const product = await tx.product.create({ data: { vendorId: vendor.id, sku: `KGR-${token}`, slug: `${this.slug(dto.name)}-${token.toLowerCase()}` } });
      const revision = await tx.productRevision.create({ data: { productId: product.id, revisionNumber: 1, ...dto } as any });
      const inventory = await tx.productInventory.create({ data: { productId: product.id } });
      return { ...product, editableRevision: revision, inventory };
    });
  }

  async listOwn(userId: string, query: PageQueryDto) {
    const vendor = await this.vendor(userId); const skip = (query.page - 1) * query.limit;
    const where: any = { vendorId: vendor.id, ...(query.visibility ? { visibility: query.visibility } : {}), revisions: { some: { ...(query.search ? { name: { contains: query.search, mode: 'insensitive' } } : {}), ...(query.categoryId ? { categoryId: query.categoryId } : {}), ...(query.reviewStatus ? { status: query.reviewStatus } : {}) } } };
    const [items, total] = await this.prisma.$transaction([this.prisma.product.findMany({ where, skip, take: query.limit, orderBy: { createdAt: 'desc' }, include: { publishedRevision: { include: { images: true, category: true } }, revisions: { orderBy: { revisionNumber: 'desc' }, take: 1, include: { images: true, category: true } }, inventory: true } }), this.prisma.product.count({ where })]);
    return { items, pagination: { page: query.page, limit: query.limit, total } };
  }
  async ownDetail(userId: string, id: string) { const product = await this.owned(userId, id); return product; }

  async updateProduct(userId: string, id: string, dto: UpdateProductDto) {
    await this.eligibility.assertCanSell(userId);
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
    this.validateContent({ ...revision, ...dto });
    const changed = await tx.productRevision.updateMany({ where: { id: revision.id, status: { in: editable } }, data: dto as any });
    if (!changed.count) this.fail(ErrorCode.PRODUCT_REVISION_CONFLICT, 'Revision is no longer editable', HttpStatus.CONFLICT);
    return tx.productRevision.findUniqueOrThrow({ where: { id: revision.id } });
    });
  }

  async submit(userId: string, id: string) {
    await this.eligibility.assertCanSell(userId); const product = await this.owned(userId, id);
    const revision = product.revisions.find((r: any) => editable.includes(r.status));
    if (!revision) this.fail(ErrorCode.INVALID_PRODUCT_TRANSITION, 'No editable revision to submit', HttpStatus.CONFLICT);
    await this.category(revision.categoryId, true); this.validateContent(revision);
    const result = await this.prisma.productRevision.updateMany({ where: { id: revision.id, status: { in: editable } }, data: { status: ProductRevisionStatus.PENDING_REVIEW, submittedAt: new Date() } });
    if (result.count !== 1) this.fail(ErrorCode.PRODUCT_REVISION_CONFLICT, 'Revision was concurrently changed', HttpStatus.CONFLICT);
    return this.prisma.productRevision.findUniqueOrThrow({ where: { id: revision.id }, include: { images: true, category: true } });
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

  async adminList(query: PageQueryDto, adminId: string) {
    await this.assertAdmin(adminId);
    const where: any = { ...(query.vendorId ? { vendorId: query.vendorId } : {}), ...(query.visibility ? { visibility: query.visibility } : {}), revisions: { some: { ...(query.search ? { name: { contains: query.search, mode: 'insensitive' } } : {}), ...(query.categoryId ? { categoryId: query.categoryId } : {}), ...(query.reviewStatus ? { status: query.reviewStatus } : {}) } } };
    if (query.submittedFrom || query.submittedTo) where.revisions.some.submittedAt = { ...(query.submittedFrom ? { gte: new Date(query.submittedFrom) } : {}), ...(query.submittedTo ? { lte: new Date(query.submittedTo) } : {}) };
    const [items, total] = await this.prisma.$transaction([this.prisma.product.findMany({ where, skip: (query.page - 1) * query.limit, take: query.limit, orderBy: { createdAt: 'desc' }, include: { vendor: { select: { displayName: true } }, publishedRevision: true, revisions: { orderBy: { revisionNumber: 'desc' }, take: 1, include: { category: true, images: true } } } }), this.prisma.product.count({ where })]);
    return { items, pagination: { page: query.page, limit: query.limit, total } };
  }
  adminDetail(id: string) { return this.prisma.product.findUnique({ where: { id }, include: { vendor: { include: { user: { select: { accountStatus: true } } } }, publishedRevision: { include: { images: true, category: true } }, revisions: { include: { images: true, category: true }, orderBy: { revisionNumber: 'desc' } }, reviews: { orderBy: { createdAt: 'desc' } }, inventory: true } }).then((p: any) => p ?? this.notFound()); }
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
        if (product.inventory && indivisible.includes(revision.saleUnit) && !product.inventory.onHandQuantity.isInteger()) this.fail(ErrorCode.INVALID_PRODUCT_DATA, 'Stock must be whole for the proposed sale unit', HttpStatus.CONFLICT);
      }
      const status = dto.decision === ProductReviewDecision.APPROVE ? ProductRevisionStatus.APPROVED : dto.decision === ProductReviewDecision.NEEDS_CHANGES ? ProductRevisionStatus.NEEDS_CHANGES : ProductRevisionStatus.REJECTED;
      const changed = await tx.productRevision.updateMany({ where: { id: revision.id, status: ProductRevisionStatus.PENDING_REVIEW }, data: { status, ...(status === ProductRevisionStatus.APPROVED ? { approvedAt: new Date() } : {}) } });
      if (!changed.count) this.fail(ErrorCode.PRODUCT_REVISION_CONFLICT, 'Revision was concurrently reviewed', HttpStatus.CONFLICT);
      await tx.productReview.create({ data: { productId: id, revisionId: revision.id, adminUserId: adminId, decision: dto.decision, ...(dto.reason !== undefined ? { reason: dto.reason } : {}) } });
      if (status === ProductRevisionStatus.APPROVED) await tx.product.update({ where: { id }, data: { publishedRevisionId: revision.id } });
      return tx.productRevision.findUniqueOrThrow({ where: { id: revision.id }, include: { images: true, category: true } });
    });
  }

  async catalog(query: PageQueryDto & any) {
    const where: any = this.publicWhere({ ...(query.categoryId ? { categoryId: query.categoryId } : {}), ...(query.search ? { name: { contains: query.search, mode: 'insensitive' } } : {}), ...(query.province ? { originProvince: { equals: query.province, mode: 'insensitive' } } : {}), ...(query.minPrice !== undefined || query.maxPrice !== undefined ? { unitPriceVnd: { ...(query.minPrice !== undefined ? { gte: query.minPrice } : {}), ...(query.maxPrice !== undefined ? { lte: query.maxPrice } : {}) } } : {}) });
    if (query.vendorId) where.vendorId = query.vendorId;
    if (query.preorderEnabled !== undefined) where.preorderEnabled = query.preorderEnabled;
    if (query.availability) {
      const field = this.prisma.productInventory.fields;
      where.inventory = { is: { onHandQuantity: query.availability === 'IN_STOCK' ? { gt: field.reservedQuantity } : { lte: field.reservedQuantity } } };
      if (query.availability !== 'IN_STOCK') where.preorderEnabled = query.availability === 'PREORDER_AVAILABLE';
    }
    const orderBy: any = query.sort === 'priceAsc' || query.sort === 'priceDesc' ? [{ publishedRevision: { unitPriceVnd: query.sort === 'priceAsc' ? 'asc' : 'desc' } }, { id: 'asc' }] : [{ createdAt: 'desc' }, { id: 'asc' }];
    const [products, total] = await this.prisma.$transaction([this.prisma.product.findMany({ where, skip: (query.page - 1) * query.limit, take: query.limit, orderBy, include: this.publicInclude() }), this.prisma.product.count({ where })]);
    return { items: products.map(p => this.publicView(p)), pagination: { page: query.page, limit: query.limit, total, pages: Math.ceil(total / query.limit) } };
  }
  async publicDetail(slug: string) {
    const product = await this.prisma.product.findFirst({ where: { slug, ...this.publicWhere() }, include: this.publicInclude() });
    if (!product) this.notFound();
    return {
      ...this.publicView(product),
      publicPaymentPolicy: await this.paymentPolicies.getPublicProductPaymentPolicy(product.id),
    };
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

  private publicWhere(extra: any = {}) { const now = new Date(); return { visibility: ProductVisibility.ACTIVE, publishedRevision: { is: { status: ProductRevisionStatus.APPROVED, category: { isActive: true }, ...extra } }, vendor: { is: { user: { accountStatus: AccountStatus.ACTIVE }, applications: { some: { status: VendorApplicationStatus.APPROVED } }, agreements: { some: { status: VendorAgreementStatus.SIGNED, AND: [{ OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: now } }] }, { OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: now } }] }] } } } } }; }
  private publicInclude(): any { return { publishedRevision: { include: { category: true, images: { orderBy: { displayOrder: 'asc' } } } }, inventory: true, vendor: { select: { displayName: true, logoUrl: true, coverImageUrl: true, applications: { where: { status: VendorApplicationStatus.APPROVED }, orderBy: { approvedAt: 'desc' }, take: 1, select: { businessType: true, province: true, businessDescription: true } } } } }; }
  private publicView(p: any) { const r = p.publishedRevision; return { ...r, id: p.id, vendorId: p.vendorId, sku: p.sku, slug: p.slug, visibility: p.visibility, preorderEnabled: p.preorderEnabled, preorderLeadDays: p.preorderLeadDays, certificationVerified: false, images: r.images.map((i: any) => ({ id: i.id, altText: i.altText, displayOrder: i.displayOrder, isMain: i.isMain, url: (i.storageKey && (i.storageKey.startsWith('http://') || i.storageKey.startsWith('https://'))) ? i.storageKey : `/api/v1/products/${p.id}/images/${i.id}` })), inventory: this.inventoryView(p.inventory, p), vendor: { id: p.vendorId, displayName: p.vendor.displayName, logoUrl: p.vendor.logoUrl ?? null, coverImageUrl: p.vendor.coverImageUrl ?? null, ...(p.vendor.applications[0] ?? {}) } }; }
  private inventoryView(i: any, p: any) { const available = Number(i.onHandQuantity) - Number(i.reservedQuantity); return { onHandQuantity: i.onHandQuantity, reservedQuantity: i.reservedQuantity, availableQuantity: available, availability: available > 0 ? 'IN_STOCK' : p.preorderEnabled ? 'PREORDER_AVAILABLE' : 'OUT_OF_STOCK', version: i.version }; }
  private async vendor(userId: string) { const v = await this.prisma.vendorProfile.findUnique({ where: { userId } }); if (!v) this.fail(ErrorCode.FORBIDDEN, 'Vendor profile not found', HttpStatus.FORBIDDEN); return v; }
  private async assertAdmin(id: string) {
    const admin = await this.prisma.user.findFirst({ where: { id, role: 'ADMIN', accountStatus: AccountStatus.ACTIVE }, select: { id: true } });
    if (!admin) this.fail(ErrorCode.FORBIDDEN, 'Active administrator required', HttpStatus.FORBIDDEN);
  }
  private async category(id: string, active: boolean) { const c = await this.prisma.category.findFirst({ where: { id, ...(active ? { isActive: true } : {}) } }); if (!c) this.fail(ErrorCode.CATEGORY_NOT_FOUND, 'Category not found or inactive', HttpStatus.NOT_FOUND); return c; }
  private async owned(userId: string, id: string): Promise<any> { const p = await this.prisma.product.findFirst({ where: { id, vendor: { userId } }, include: { inventory: true, publishedRevision: { include: { images: true } }, revisions: { include: { images: { include: { revision: true } }, category: true }, orderBy: { revisionNumber: 'desc' } }, reviews: { orderBy: { createdAt: 'desc' } } } }); if (!p) this.notFound(); return p; }
  private validateContent(d: any) { if (!d.name?.trim() || !d.description?.trim() || d.unitPriceVnd < 1 || Number(d.minimumOrderQuantity) <= 0) this.fail(ErrorCode.INVALID_PRODUCT_DATA, 'Invalid product content, price or minimum quantity', HttpStatus.UNPROCESSABLE_ENTITY); if (indivisible.includes(d.saleUnit) && !Number.isInteger(Number(d.minimumOrderQuantity))) this.fail(ErrorCode.INVALID_PRODUCT_DATA, 'This sale unit requires a whole minimum quantity', HttpStatus.UNPROCESSABLE_ENTITY); }
  private copyRevision(r: any, productId: string, revisionNumber: number): any {
    return { productId, revisionNumber, status: ProductRevisionStatus.DRAFT, categoryId: r.categoryId, name: r.name, description: r.description, originProvince: r.originProvince, originDistrict: r.originDistrict, variety: r.variety, grade: r.grade, packagingDescription: r.packagingDescription, storageCondition: r.storageCondition, shelfLifeDays: r.shelfLifeDays, saleUnit: r.saleUnit, unitPriceVnd: r.unitPriceVnd, minimumOrderQuantity: r.minimumOrderQuantity, certificationClaims: r.certificationClaims, attributes: r.attributes };
  }
  private slug(v: string) { return v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }
  private notFound(): never { return this.fail(ErrorCode.PRODUCT_NOT_FOUND, 'Product not found', HttpStatus.NOT_FOUND); }
  private fail(code: any, message: string, status: HttpStatus): never { throw new AppException(code, message, status); }
}
