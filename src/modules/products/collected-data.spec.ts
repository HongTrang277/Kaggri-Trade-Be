import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { prepareCollectedData, imageReference } from './collected-data.js';
import { ProductContentDto } from './dto/product.dto.js';
import { UpsertVendorApplicationDto } from '../vendor-onboarding/dto/upsert-application.dto.js';

const vendors = JSON.parse(readFileSync('seed-data/raw/vendors-50.json', 'utf8'));
const products = JSON.parse(readFileSync('seed-data/raw/products-50-vendors.json', 'utf8'));
const result = prepareCollectedData(vendors, products);

describe('Collected dataset business normalization', () => {
  it('preserves all source records and stable ownership', () => {
    expect(result.vendors).toHaveLength(50); expect(result.products).toHaveLength(285);
    expect(new Set(result.products.map(p => p.importKey)).size).toBe(285);
    expect(Object.keys(result.vendorMapping)).toHaveLength(50);
  });
  it.each([
    ['SP0022', 'tea-coffee'], ['SP0033', 'dried-agricultural-products'],
    ['SP0050', 'dried-agricultural-products'], ['SP0015', 'agricultural-byproducts'],
    ['SP0032', 'vegetables'], ['SP0054', 'flowers-plants'],
  ])('classifies %s as %s', (id, category) => {
    expect(result.products.find(p => p.importKey === `collected-demo:${id}`)?.categorySlug).toBe(category);
  });
  it('all 50 vendor drafts pass the existing partial application DTO without fabricated data', async () => {
    for (const vendor of result.vendors) {
      expect(await validate(plainToInstance(UpsertVendorApplicationDto, vendor.applicationDraft), { whitelist: true, forbidNonWhitelisted: true })).toEqual([]);
      expect(vendor.applicationDraft).not.toHaveProperty('contactPhone');
      expect(vendor.applicationDraft).not.toHaveProperty('district');
      expect(vendor.applicationDraft).not.toHaveProperty('taxCode');
      expect(vendor.sellingEligible).toBe(false);
    }
  });
  it('all 285 normalized products pass the real product content DTO', async () => {
    for (const product of result.products) {
      const content: Record<string, unknown> = { ...product };
      for (const key of ['importKey', 'vendorLabel', 'categorySlug', 'currentStock', 'preorderEnabled', 'images', 'preorderLeadDays']) delete content[key];
      expect(await validate(plainToInstance(ProductContentDto, { ...content, categoryId: '00000000-0000-4000-8000-000000000001' }), { whitelist: true, forbidNonWhitelisted: true })).toEqual([]);
    }
  });
  it('does not claim external images or certifications are verified', () => {
    for (const product of result.products) { expect(product.images).toEqual([]); expect(product.attributes.originVerification).toBe('UNVERIFIED'); }
    for (const source of result.imageSources) expect(source.mainImage.usableForPublication).toBe(false);
  });
  it('preserves shelf life text rather than inventing an expiry date', () => {
    expect(result.products[0]?.attributes.shelfLifeDescription).toBe(products.products[0].shelf_life);
    expect(result.products[0]).not.toHaveProperty('shelfLifeDays');
  });
  it('contains separate stockout, preorder and fractional quantity fixtures', () => {
    expect(result.scenarios).toHaveLength(5);
    expect(result.scenarios.find(s => s.key === 'fractional-kg')?.minimumOrderQuantity).toBe(0.5);
    expect(result.scenarios.find(s => s.key === 'below-moq')?.currentStock).toBe(0.5);
  });
  it('rejects duplicate vendors, orphan products and untrusted image hosts', () => {
    expect(() => prepareCollectedData({ ...vendors, vendors: [...vendors.vendors, vendors.vendors[0]] }, products)).toThrow('vendor');
    expect(() => prepareCollectedData(vendors, { ...products, products: [{ ...products.products[0], vendor_id: 'missing' }] })).toThrow('mismatch');
    expect(() => imageReference('https://example.com/image.jpg')).toThrow('source');
  });
});
