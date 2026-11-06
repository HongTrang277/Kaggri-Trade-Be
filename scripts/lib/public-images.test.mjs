import { test } from 'node:test';
import assert from 'node:assert/strict';
import { externalImageMetadata, shouldRestoreDemoImage, updateProductPublicImages } from './public-images.mjs';

const placeholderHash = 'known-demo-png-hash';
const source = { product_id: 'SP1', product_name: 'Product', main_image: 'https://example.com/main.png?utm_source=demo', extra_images: ['https://example.com/extra.jpg'] };
const placeholder = () => ({ id: 'placeholder', storageKey: 'products/demo.png', sha256Hash: placeholderHash, sizeBytes: 100, isMain: true, displayOrder: 0 });
function fixture({ published = true, images = [placeholder()] } = {}) {
  const publishedRevision = { id: 'published', images: structuredClone(images) };
  const draft = { id: 'draft', images: [{ ...placeholder(), id: 'draft-placeholder' }] };
  const writes = [];
  const tx = {
    product: { findUnique: async () => ({ publishedRevision: published ? publishedRevision : null, revisions: [draft] }) },
    productImage: {
      update: async ({ where, data }) => {
        writes.push({ action: 'update', id: where.id });
        const image = [...publishedRevision.images, ...draft.images].find((row) => row.id === where.id);
        Object.assign(image, data);
      },
      create: async ({ data }) => {
        writes.push({ action: 'create', revisionId: data.revisionId });
        const revision = data.revisionId === 'published' ? publishedRevision : draft;
        revision.images.push({ id: `new-${writes.length}`, ...data });
      },
      deleteMany: async ({ where }) => {
        writes.push({ action: 'delete', ids: where.id.in });
        for (const revision of [publishedRevision, draft]) revision.images = revision.images.filter((row) => !where.id.in.includes(row.id));
      },
    },
  };
  return { tx, publishedRevision, draft, writes };
}

test('URL metadata clears file metadata and keeps functional query parameters', () => {
  const metadata = externalImageMetadata('https://example.com/photo.png?width=800&utm_source=demo&token=abc');
  assert.equal(metadata.storageKey, 'https://example.com/photo.png?width=800&token=abc');
  assert.equal(metadata.sizeBytes, 0);
  assert.equal(metadata.mimeType, 'application/octet-stream');
  assert.equal(metadata.sha256Hash.length, 64);
  assert.notEqual(metadata.sha256Hash, placeholderHash);
});

test('invalid and credential-bearing image URLs are rejected', () => {
  for (const value of ['file:///image.jpg', 'javascript:alert(1)', 'https://user:secret@example.com/a.jpg']) {
    assert.throws(() => externalImageMetadata(value));
  }
});

test('restore skips external URLs even if they retain an old placeholder hash', () => {
  assert.equal(shouldRestoreDemoImage({ storageKey: 'https://example.com/image.jpg', sha256Hash: placeholderHash }, placeholderHash), false);
  assert.equal(shouldRestoreDemoImage(placeholder(), placeholderHash), true);
  assert.equal(shouldRestoreDemoImage({ ...placeholder(), sha256Hash: 'vendor-upload' }, placeholderHash), false);
});

test('updates the published revision and leaves a newer draft untouched', async () => {
  const { tx, publishedRevision, draft } = fixture();
  draft.images[0].id = 'draft-upload';
  const beforeDraft = structuredClone(draft);
  await updateProductPublicImages(tx, source, placeholderHash);
  assert.equal(publishedRevision.images[0].storageKey, 'https://example.com/main.png');
  assert.equal(publishedRevision.images[0].sizeBytes, 0);
  assert.notEqual(publishedRevision.images[0].sha256Hash, placeholderHash);
  assert.deepEqual(draft, beforeDraft);
});

test('falls back to latest revision only for products without a published revision', async () => {
  const { tx, draft } = fixture({ published: false });
  await updateProductPublicImages(tx, source, placeholderHash);
  assert.equal(draft.images[0].storageKey, 'https://example.com/main.png');
});

test('rerunning the import preserves IDs and does not duplicate images', async () => {
  const { tx, publishedRevision } = fixture();
  await updateProductPublicImages(tx, source, placeholderHash);
  const before = structuredClone(publishedRevision.images);
  const result = await updateProductPublicImages(tx, source, placeholderHash);
  assert.equal(result.created, 0);
  assert.deepEqual(publishedRevision.images, before);
});

test('preserves a vendor upload rather than overwriting it with fixture images', async () => {
  const { tx, publishedRevision, writes } = fixture({ images: [{ ...placeholder(), sha256Hash: 'vendor-upload' }] });
  const before = structuredClone(publishedRevision.images);
  assert.equal((await updateProductPublicImages(tx, source, placeholderHash)).skipped, true);
  assert.deepEqual(publishedRevision.images, before);
  assert.deepEqual(writes, []);
});

test('repairs legacy external image metadata left by the previous script', async () => {
  const { tx, publishedRevision } = fixture({ images: [{ ...placeholder(), storageKey: 'https://example.com/main.png' }] });
  await updateProductPublicImages(tx, source, placeholderHash);
  const main = publishedRevision.images.find((image) => image.isMain);
  assert.equal(main.sizeBytes, 0);
  assert.equal(shouldRestoreDemoImage(main, placeholderHash), false);
});

test('rejects excessive image lists before making writes', async () => {
  const { tx, writes } = fixture();
  await assert.rejects(updateProductPublicImages(tx, { ...source, extra_images: Array(5).fill(source.main_image) }, placeholderHash));
  assert.deepEqual(writes, []);
});
