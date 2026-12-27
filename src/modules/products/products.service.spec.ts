import { describe, expect, it, vi } from 'vitest';
import { ProductReviewDecision, ProductRevisionStatus, SaleUnit } from '../../generated/prisma/enums.js';
import { ProductsService } from './products.service.js';
import { parseProductRows } from './product-import.js';

const dto = { name: 'Cà chua', categoryId: 'cat-1', description: 'Cà chua sạch demo', saleUnit: SaleUnit.KG, unitPriceVnd: 32000, minimumOrderQuantity: 5 };
const make = () => {
  const tx: any = { product: { create: vi.fn().mockResolvedValue({ id: 'p1' }), update: vi.fn() }, productRevision: { create: vi.fn().mockResolvedValue({ id: 'r1' }), findFirst: vi.fn(), updateMany: vi.fn(), findUniqueOrThrow: vi.fn() }, productInventory: { create: vi.fn().mockResolvedValue({ id: 'i1' }) }, productReview: { create: vi.fn() } };
  const prisma: any = { user: { findFirst: vi.fn().mockResolvedValue({ id: 'admin' }) }, vendorProfile: { findUnique: vi.fn().mockResolvedValue({ id: 'v1' }) }, category: { findFirst: vi.fn().mockResolvedValue({ id: 'cat-1', isActive: true }) }, $transaction: vi.fn(async (arg: any) => typeof arg === 'function' ? arg(tx) : Promise.all(arg)) };
  const eligibility: any = { assertCanSell: vi.fn().mockResolvedValue(undefined) };
  const service = new ProductsService(prisma, eligibility, { get: vi.fn() } as any, {} as any, {
    getPublicProductPaymentPolicy: vi.fn().mockResolvedValue(undefined),
    assertStorePolicyConfigured: vi.fn().mockResolvedValue(undefined),
  } as any);
  return { service, prisma, tx, eligibility };
};

describe('ProductsService', () => {
  it('only includes categories with published offers for buyers and keeps the active taxonomy for vendors', async () => {
    const { service, prisma } = make();
    prisma.category.findMany = vi.fn().mockResolvedValue([]);
    await service.listCategories();
    await service.listVendorCategories();
    expect(prisma.category.findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
      where: {
        isActive: true,
        revisions: { some: { publishedBy: { is: expect.objectContaining({
          visibility: 'ACTIVE',
          publishedRevision: { is: expect.objectContaining({ status: 'APPROVED' }) },
        }) } } },
      },
    }));
    expect(prisma.category.findMany).toHaveBeenNthCalledWith(2, expect.objectContaining({ where: { isActive: true } }));
  });
  it('keeps vendor identity in the public catalog and detail for filtering and cart grouping', async () => {
    const { service, prisma } = make();
    const product = {
      id: 'p1', vendorId: 'v1', slug: 'tomato', sku: 'T1',
      publishedRevision: { name: 'Tomato', images: [] },
      inventory: { onHandQuantity: 20, reservedQuantity: 5 },
      vendor: { displayName: 'Farm', applications: [] },
    };
    prisma.product = {
      findMany: vi.fn().mockResolvedValue([product]), count: vi.fn().mockResolvedValue(1),
      findFirst: vi.fn().mockResolvedValue(product),
    };
    const catalog = await service.catalog({ page: 1, limit: 12 });
    const detail = await service.publicDetail('tomato');
    for (const item of [catalog.items[0], detail]) {
      expect(item).toMatchObject({ vendorId: 'v1', vendor: { id: 'v1', displayName: 'Farm' } });
    }
  });
  it('rejects ineligible vendor before any product write', async () => {
    const { service, eligibility, tx } = make(); eligibility.assertCanSell.mockRejectedValue(new Error('ineligible'));
    await expect(service.createProduct('u1', dto)).rejects.toThrow('ineligible'); expect(tx.product.create).not.toHaveBeenCalled();
  });
  it('enforces admin authorization inside the service', async () => {
    const { service, prisma } = make(); prisma.user.findFirst.mockResolvedValue(null);
    await expect(service.decide('vendor', 'p1', { revisionId: 'r1', decision: ProductReviewDecision.APPROVE })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('does not expose another vendors product through detail', async () => {
    const { service, prisma } = make(); prisma.product = { findFirst: vi.fn().mockResolvedValue(null) };
    await expect(service.ownDetail('other-user', 'p1')).rejects.toMatchObject({ code: 'PRODUCT_NOT_FOUND' });
    expect(prisma.product.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'p1', vendor: { userId: 'other-user' } } }));
  });
  it.each([0, -1])('rejects invalid product price %s', async price => {
    const { service, tx } = make(); await expect(service.createProduct('u1', { ...dto, unitPriceVnd: price })).rejects.toMatchObject({ code: 'INVALID_PRODUCT_DATA' }); expect(tx.product.create).not.toHaveBeenCalled();
  });
  it('saves quantity price tiers that rise in quantity and fall in price', async () => {
    const { service, tx } = make();
    const priceTiers = [{ minQuantity: 50, unitPriceVnd: 30000 }, { minQuantity: 200, unitPriceVnd: 27000 }];
    await service.createProduct('u1', { ...dto, priceTiers });
    expect(tx.productRevision.create.mock.calls[0][0].data.priceTiers).toEqual(priceTiers);
  });
  it.each([
    ['starts at the minimum order', SaleUnit.KG, [{ minQuantity: 5, unitPriceVnd: 30000 }]],
    ['is not cheaper than the base price', SaleUnit.KG, [{ minQuantity: 50, unitPriceVnd: 32000 }]],
    ['has quantities out of order', SaleUnit.KG, [{ minQuantity: 200, unitPriceVnd: 30000 }, { minQuantity: 50, unitPriceVnd: 27000 }]],
    ['gets more expensive', SaleUnit.KG, [{ minQuantity: 50, unitPriceVnd: 27000 }, { minQuantity: 200, unitPriceVnd: 30000 }]],
    ['splits a whole unit', SaleUnit.BOX, [{ minQuantity: 10.5, unitPriceVnd: 30000 }]],
  ])('rejects a price tier that %s', async (_reason, saleUnit, priceTiers) => {
    const { service, tx } = make();
    await expect(service.createProduct('u1', { ...dto, saleUnit, priceTiers })).rejects.toMatchObject({ code: 'INVALID_PRODUCT_DATA' });
    expect(tx.product.create).not.toHaveBeenCalled();
  });
  it('rejects an inactive or unknown category', async () => {
    const { service, prisma } = make(); prisma.category.findFirst.mockResolvedValue(null);
    await expect(service.createProduct('u1', dto)).rejects.toMatchObject({ code: 'CATEGORY_NOT_FOUND' });
  });
  it.each([{ onHand: 10, reserved: 0, delta: -11 }, { onHand: 10, reserved: 8, delta: -3 }])('rejects stock below zero or reserved quantity: %j', async stock => {
    const { service, prisma } = make(); prisma.product = { findFirst: vi.fn().mockResolvedValue({ id: 'p1', revisions: [{ saleUnit: SaleUnit.KG }] }) }; prisma.productInventory = { findUniqueOrThrow: vi.fn().mockResolvedValue({ id: 'i1', version: 1, onHandQuantity: stock.onHand, reservedQuantity: stock.reserved }) };
    await expect(service.adjustInventory('u1', 'p1', { changeQuantity: stock.delta, reason: 'test reduction' })).rejects.toMatchObject({ code: 'INVENTORY_INSUFFICIENT' });
  });
  it('rejects fractional stock for BOX units', async () => {
    const { service, prisma } = make(); prisma.product = { findFirst: vi.fn().mockResolvedValue({ id: 'p1', revisions: [{ saleUnit: SaleUnit.BOX }] }) }; prisma.productInventory = { findUniqueOrThrow: vi.fn().mockResolvedValue({ id: 'i1', version: 1, onHandQuantity: 10, reservedQuantity: 0 }) };
    await expect(service.adjustInventory('u1', 'p1', { changeQuantity: 0.5, reason: 'test' })).rejects.toMatchObject({ code: 'INVALID_STOCK_ADJUSTMENT' });
  });
  it('parses CSV quoted fields and numeric stock', () => {
    expect(parseProductRows('name,currentStock\n"Tomato, red",0.5', true)).toEqual([{ name: 'Tomato, red', currentStock: 0.5 }]);
  });
  it('rejects malformed JSON import root', () => { expect(() => parseProductRows('{}')).toThrow('array'); });
  it('rejects malformed CSV quotes', () => { expect(() => parseProductRows('name\n"bad', true)).toThrow('quote'); });
  it('enforces selling eligibility before creating a draft', async () => {
    const { service, eligibility, tx } = make(); await service.createProduct('u1', dto);
    expect(eligibility.assertCanSell).toHaveBeenCalledWith('u1'); expect(tx.productRevision.create).toHaveBeenCalled(); expect(tx.productInventory.create).toHaveBeenCalled();
  });
  it('rejects fractional MOQ for indivisible units', async () => {
    const { service } = make(); await expect(service.createProduct('u1', { ...dto, saleUnit: SaleUnit.BOX, minimumOrderQuantity: 0.5 })).rejects.toMatchObject({ code: 'INVALID_PRODUCT_DATA' });
  });
  it('requires a reason when admin requests changes', async () => {
    const { service } = make(); await expect(service.decide('admin', 'p1', { revisionId: 'r1', decision: ProductReviewDecision.NEEDS_CHANGES })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
  it('publishes only through an atomic approval decision', async () => {
    const { service, tx } = make(); tx.productRevision.findFirst.mockResolvedValue({ id: 'r1' }); tx.productRevision.updateMany.mockResolvedValue({ count: 1 }); tx.productRevision.findUniqueOrThrow.mockResolvedValue({ id: 'r1', status: ProductRevisionStatus.APPROVED });
    tx.$queryRaw = vi.fn(); tx.product.findUniqueOrThrow = vi.fn().mockResolvedValue({ vendor: { userId: 'u1' } });
    await service.decide('admin', 'p1', { revisionId: 'r1', decision: ProductReviewDecision.APPROVE });
    expect(tx.product.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { publishedRevisionId: 'r1' } });
  });

  it('rejects commodity belonging to a different category', async () => {
    const { service, prisma } = make();
    prisma.commodity = { findFirst: vi.fn().mockResolvedValue({ id: 'cmd-1', categoryId: 'cat-other', isActive: true }) };
    await expect(service.createProduct('u1', { ...dto, commodityId: 'cmd-1' })).rejects.toMatchObject({ code: 'INVALID_PRODUCT_DATA' });
  });

  it('rejects variety without parent commodity or mismatched commodity', async () => {
    const { service, prisma } = make();
    await expect(service.createProduct('u1', { ...dto, varietyId: 'var-1' })).rejects.toMatchObject({ code: 'INVALID_PRODUCT_DATA' });
    prisma.commodity = { findFirst: vi.fn().mockResolvedValue({ id: 'cmd-1', categoryId: 'cat-1', isActive: true }) };
    prisma.commodityVariety = { findFirst: vi.fn().mockResolvedValue({ id: 'var-1', commodityId: 'cmd-other', isActive: true }) };
    await expect(service.createProduct('u1', { ...dto, commodityId: 'cmd-1', varietyId: 'var-1' })).rejects.toMatchObject({ code: 'INVALID_PRODUCT_DATA' });
  });

  it('rejects cross-vendor warehouse selection', async () => {
    const { service, prisma } = make();
    prisma.vendorWarehouse = { findFirst: vi.fn().mockResolvedValue(null) };
    await expect(service.createProduct('u1', { ...dto, warehouseId: 'wh-other-vendor' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('requires a valid commodity before submitting a revision for review', async () => {
    const { service, prisma } = make();
    prisma.product = {
      findFirst: vi.fn().mockResolvedValue({
        id: 'p1',
        vendorId: 'v1',
        revisions: [{ id: 'r1', status: ProductRevisionStatus.DRAFT, categoryId: 'cat-1', commodityId: null, name: 'Cà chua', description: 'Mô tả', saleUnit: SaleUnit.KG, unitPriceVnd: 30000, minimumOrderQuantity: 5 }],
      }),
    };
    await expect(service.submit('u1', 'p1')).rejects.toMatchObject({ code: 'INVALID_PRODUCT_DATA' });
  });

  it('enforces admin RBAC on taxonomy creation endpoints', async () => {
    const { service, prisma } = make();
    prisma.user.findFirst.mockResolvedValue(null);
    await expect(service.createCommodity({ categoryId: 'cat-1', code: 'CMD-TEST', name: 'Test', slug: 'test' }, 'non-admin')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(service.createVariety({ commodityId: 'cmd-1', code: 'VAR-TEST', name: 'Test', slug: 'test' }, 'non-admin')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(service.createGrade({ code: 'G1', name: 'Loại 1' }, 'non-admin')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
