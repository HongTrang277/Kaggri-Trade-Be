import { createHash } from 'node:crypto';

export const isPublicImageUrl = (value) => typeof value === 'string' && /^https?:\/\//i.test(value);

// A URL hash identifies an external reference, not downloaded file bytes.
export function externalImageMetadata(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Expected a public HTTP(S) image URL');
  }
  for (const key of [...url.searchParams.keys()]) {
    if (key.toLowerCase().startsWith('utm_')) url.searchParams.delete(key);
  }
  const storageKey = url.toString();
  if (storageKey.length > 1000) throw new Error('Image URL exceeds 1000 characters');
  return {
    storageKey, mimeType: 'application/octet-stream', sizeBytes: 0,
    sha256Hash: createHash('sha256').update(storageKey).digest('hex'),
  };
}

export const shouldRestoreDemoImage = (image, placeholderHash) =>
  image.sha256Hash === placeholderHash && !isPublicImageUrl(image.storageKey);

/** Caller supplies one Prisma transaction per product. Local vendor uploads are preserved. */
export async function updateProductPublicImages(tx, source, placeholderHash) {
  const importKey = `collected-demo:${source.product_id}`;
  const product = await tx.product.findUnique({
    where: { importKey },
    include: {
      publishedRevision: { include: { images: true } },
      revisions: { orderBy: { revisionNumber: 'desc' }, take: 1, include: { images: true } },
    },
  });
  const revision = product?.publishedRevision ?? product?.revisions[0];
  if (!revision) return { updated: 0, created: 0, skipped: true };
  const desired = [
    ...(source.main_image ? [{ ...externalImageMetadata(source.main_image), isMain: true, displayOrder: 0, altText: source.product_name }] : []),
    ...(source.extra_images ?? []).map((url, index) => ({
      ...externalImageMetadata(url), isMain: false, displayOrder: index + 1,
      altText: `${source.product_name} - ảnh ${index + 1}`,
    })),
  ];
  if (desired.length > 5) throw new Error(`Too many images for ${importKey}`);
  if (!desired.length) return { updated: 0, created: 0, skipped: true };
  const urls = new Set(desired.map((image) => image.storageKey));
  const managed = revision.images.filter((image) => image.sha256Hash === placeholderHash || urls.has(image.storageKey));
  const managedIds = new Set(managed.map((image) => image.id));
  // An unknown image may have been uploaded or edited by the vendor after seeding.
  if (revision.images.some((image) => !managedIds.has(image.id))) {
    return { updated: 0, created: 0, skipped: true };
  }
  let updated = 0;
  let created = 0;
  const used = new Set();
  for (const data of desired) {
    const existing = managed.find((image) => !used.has(image.id) && image.storageKey === data.storageKey)
      ?? managed.find((image) => !used.has(image.id) && image.isMain === data.isMain && image.displayOrder === data.displayOrder)
      ?? managed.find((image) => !used.has(image.id));
    if (existing) {
      used.add(existing.id);
      await tx.productImage.update({ where: { id: existing.id }, data });
      updated++;
    } else {
      await tx.productImage.create({ data: { revisionId: revision.id, ...data } });
      created++;
    }
  }
  const removedIds = managed.filter((image) => !used.has(image.id)).map((image) => image.id);
  if (removedIds.length) await tx.productImage.deleteMany({ where: { id: { in: removedIds } } });
  return { updated, created, skipped: false };
}
