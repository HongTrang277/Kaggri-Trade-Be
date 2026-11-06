type Row = Record<string, any>;

export const collectedCategories = [
  { name: 'Rau củ', slug: 'vegetables' }, { name: 'Trái cây', slug: 'fruits' },
  { name: 'Gạo và ngũ cốc', slug: 'rice-grains' }, { name: 'Nấm', slug: 'mushrooms' },
  { name: 'Gia vị', slug: 'spices' }, { name: 'Nông sản khô', slug: 'dried-agricultural-products' },
  { name: 'Hoa và cây trồng', slug: 'flowers-plants' }, { name: 'Trà và cà phê', slug: 'tea-coffee' },
  { name: 'Phụ phẩm nông nghiệp', slug: 'agricultural-byproducts' },
].map((c, index) => ({ ...c, displayOrder: index + 1 }));

export function collectedCategory(product: Row): string {
  // Processed goods cannot be classified solely from their original crop group.
  if (['Gừng', 'Sắn', 'Khoai lang', 'Khoai tây'].includes(product.category) && /khô|sấy|bột/iu.test(product.product_name)) return 'dried-agricultural-products';
  const groups: Record<string, string[]> = {
    vegetables: ['Rau ăn lá', 'Rau củ', 'Gừng', 'Khoai lang', 'Khoai tây', 'Sắn'],
    fruits: ['Trái cây nhiệt đới', 'Trái cây theo mùa'],
    'rice-grains': ['Gạo', 'Lúa', 'Đậu', 'Mè'],
    mushrooms: ['Nấm bào ngư', 'Nấm rơm', 'Nấm linh chi'],
    spices: ['Rau gia vị', 'Hồ tiêu', 'Quế', 'Hồi'],
    'dried-agricultural-products': ['Hạt điều'],
    'tea-coffee': ['Cà phê nhân', 'Cà phê rang xay', 'Chè xanh', 'Chè khô', 'Trà thảo mộc'],
    'flowers-plants': ['Hoa cắt cành', 'Cây giống', 'Cây cảnh'],
    'agricultural-byproducts': ['Phụ phẩm lúa gạo'],
  };
  const slug = Object.keys(groups).find(key => groups[key]!.includes(product.category));
  if (!slug) throw new Error(`Unknown category: ${product.category}`);
  return slug;
}

export function imageReference(url: unknown) {
  if (typeof url !== 'string') throw new Error('Missing image URL');
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || !['thumb.wikimedia.org', 'upload.wikimedia.org', 'commons.wikimedia.org'].includes(parsed.hostname) || parsed.username || parsed.password || parsed.port) throw new Error('Unsupported illustration source');
  parsed.search = ''; parsed.hash = '';
  return { url: parsed.toString(), availability: 'NOT_CHECKED', contentReview: 'PENDING', licenseReview: 'PENDING', usableForPublication: false };
}

export function prepareCollectedData(vendorFile: Row, productFile: Row) {
  if (!vendorFile.metadata?.is_synthetic || !productFile.metadata?.is_synthetic) throw new Error('This conversion is for synthetic demo datasets only');
  const sourceVendors: Row[] = vendorFile.vendors; const sourceProducts: Row[] = productFile.products;
  const byId = new Map<string, Row>(); const emails = new Set<string>();
  const businessTypes: Record<string, string> = { HTX: 'COOPERATIVE', 'Doanh nghiệp': 'ENTERPRISE', 'Hộ kinh doanh': 'HOUSEHOLD_BUSINESS', 'Cá nhân sản xuất': 'INDIVIDUAL_PRODUCER' };
  const vendors = sourceVendors.map(v => {
    const email = String(v.contact_email).trim().toLowerCase();
    if (!v.id || byId.has(v.id) || emails.has(email) || !/^[^@\s]+@example\.com$/.test(email)) throw new Error(`Invalid/duplicate vendor: ${v.id}`);
    const businessType = businessTypes[v.vendor_type]; if (!businessType) throw new Error(`Unknown business type: ${v.id}`);
    byId.set(v.id, v); emails.add(email);
    const missing = ['contactPhone', 'district', 'requiredDocuments'];
    if (businessType !== 'INDIVIDUAL_PRODUCER') missing.push('registrationNumber', 'taxCode');
    return {
      sourceVendorId: v.id, email, synthetic: true, environment: 'DEVELOPMENT_ONLY',
      accountStatus: 'ONBOARDING_REQUIRED', onboardingStatus: 'DRAFT', sellingEligible: false,
      applicationDraft: {
        businessType, legalName: v.legal_name, displayName: `[DEMO] ${v.display_name}`,
        businessAddress: v.business_address, province: v.province_city,
        representativeName: v.representative_name, representativePosition: v.representative_position,
        businessDescription: `[Dữ liệu giả lập, chưa xác minh] ${v.description}`,
      },
      // Unknown required fields are OMITTED from the API draft, not invented or sent as invalid placeholders.
      missingBeforeSubmission: missing,
      sourceOnly: { invalidPhone: v.contact_phone, combinedMockRegistration: v.tax_code_or_business_registration_number, productionArea: v.commune_ward_or_production_area },
      illustrations: { avatar: imageReference(v.logo_or_avatar_url), cover: imageReference(v.cover_image_url) },
    };
  });
  const units: Record<string, string> = { kg: 'KG', thùng: 'BOX', bó: 'BUNCH', cây: 'PIECE', chậu: 'PIECE' };
  const ids = new Set<string>(); const imageSources: Row[] = [];
  const products = sourceProducts.map(p => {
    const owner = byId.get(p.vendor_id);
    if (!owner || owner.display_name !== p.vendor_name || !owner.agricultural_product_groups.includes(p.category)) throw new Error(`Vendor/category mismatch: ${p.product_id}`);
    if (!p.product_id || ids.has(p.product_id)) throw new Error(`Duplicate product: ${p.product_id}`); ids.add(p.product_id);
    const saleUnit = units[p.sale_unit]; if (!saleUnit) throw new Error(`Unknown sale unit: ${p.product_id}`);
    for (const [label, value] of Object.entries({ price: p.price_vnd, moq: p.moq, stock: p.stock_quantity })) if (!Number.isFinite(value)) throw new Error(`Invalid ${label}: ${p.product_id}`);
    if (!Number.isInteger(p.price_vnd) || p.price_vnd <= 0 || p.price_vnd > 2147483647 || p.moq <= 0 || p.stock_quantity < 0) throw new Error(`Invalid price/quantity: ${p.product_id}`);
    if (saleUnit !== 'KG' && (!Number.isInteger(p.moq) || !Number.isInteger(p.stock_quantity))) throw new Error(`Indivisible unit: ${p.product_id}`);
    if (!['Có', 'Không'].includes(p.preorder_supported)) throw new Error(`Invalid preorder: ${p.product_id}`);
    const preorderEnabled = p.preorder_supported === 'Có';
    if (preorderEnabled && (!Number.isInteger(p.preorder_prep_days) || p.preorder_prep_days < 1 || p.preorder_prep_days > 365)) throw new Error(`Invalid lead days: ${p.product_id}`);
    if (p.certification != null || owner.certifications?.length) throw new Error('Do not promote unverified certifications');
    imageSources.push({ importKey: `collected-demo:${p.product_id}`, vendorLabel: p.vendor_id, mainImage: imageReference(p.main_image), extraImages: (p.extra_images ?? []).map(imageReference) });
    return {
      importKey: `collected-demo:${p.product_id}`, vendorLabel: p.vendor_id,
      name: p.product_name, categorySlug: collectedCategory(p),
      description: `[Dữ liệu demo, chưa xác minh] ${String(p.description).replace(/sạch bệnh/giu, 'đặc điểm cây giống cần được xác minh')}`,
      originProvince: p.province_origin, variety: p.variety, grade: p.quality_grade,
      packagingDescription: p.packaging, storageCondition: p.storage_conditions,
      saleUnit, unitPriceVnd: p.price_vnd, minimumOrderQuantity: p.moq, currentStock: p.stock_quantity,
      preorderEnabled, ...(preorderEnabled ? { preorderLeadDays: p.preorder_prep_days } : {}),
      attributes: { synthetic: true, sourceProductId: p.product_id, originalCategory: p.category, originalSaleUnit: p.sale_unit, growingArea: p.growing_area, shelfLifeDescription: p.shelf_life, originVerification: 'UNVERIFIED', illustrationStatus: 'PENDING_REVIEW' },
      images: [] as string[],
    };
  });
  const base = products.find(p => p.saleUnit === 'KG')!;
  const scenarios = [
    { key: 'out-of-stock', currentStock: 0, minimumOrderQuantity: 1, preorderEnabled: false },
    { key: 'preorder-only', currentStock: 0, minimumOrderQuantity: 1, preorderEnabled: true },
    { key: 'below-moq', currentStock: 0.5, minimumOrderQuantity: 1, preorderEnabled: false },
    { key: 'below-moq-preorder', currentStock: 0.5, minimumOrderQuantity: 1, preorderEnabled: true },
    { key: 'fractional-kg', currentStock: 10.5, minimumOrderQuantity: 0.5, preorderEnabled: false },
  ].map(s => {
    const content: Record<string, any> = { ...base }; delete content.preorderLeadDays;
    return { ...content, ...s, importKey: `scenario-demo:${s.key}`, name: `[TEST] ${s.key}`, ...(s.preorderEnabled ? { preorderLeadDays: 3 } : {}), attributes: { ...base.attributes, testScenario: s.key } };
  });
  return { vendors, products, scenarios, categories: collectedCategories, imageSources, vendorMapping: Object.fromEntries(vendors.map(v => [v.sourceVendorId, v.email])),
    report: { synthetic: true, vendors: vendors.length, products: products.length, scenarios: scenarios.length, productionReady: false, databaseWrites: false, imageStatus: 'UNVERIFIED_REFERENCES_EXCLUDED_FROM_IMPORT', onboardingStatus: 'DRAFTS_WITH_EXPLICIT_MISSING_FIELDS', missingDataMustNotBeFabricated: true } };
}
