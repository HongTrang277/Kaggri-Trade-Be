import { PDFArray, PDFDict, PDFDocument, PDFName, type PDFObject, PDFRef, PDFStream } from '@cantoo/pdf-lib';

const serialize = (object: PDFObject | undefined): string => {
  if (!object) return '';
  const bytes = new Uint8Array(object.sizeInBytes());
  object.copyBytesInto(bytes, 0);
  return Buffer.from(bytes).toString('latin1');
};
const without = (dictionary: PDFDict, ...keys: string[]): string =>
  dictionary.entries().filter(([key]) => !keys.includes(key.asString())).map(([key, value]) => `${key.asString()} ${serialize(value)}`).sort().join('\n');
const references = (array: PDFArray | undefined): string[] => (array ? array.asArray().map((item) => item.toString()) : []);

/**
 * True when the later revision only added signature fields to the earlier one.
 * A second signer could otherwise append new page content and still leave the first signature intact.
 */
export async function onlyAddsSignatures(earlier: Buffer, later: Buffer): Promise<boolean> {
  const [before, after] = await Promise.all([earlier, later].map((data) => PDFDocument.load(data, { updateMetadata: false })));
  const root = String(before!.context.trailerInfo.Root);
  if (root !== String(after!.context.trailerInfo.Root)) return false;
  const pages = new Set(before!.getPages().map((page) => page.ref.toString()));
  if (after!.getPageCount() !== pages.size) return false;

  const isSignatureWidget = (reference: string): boolean => {
    const [number, generation] = reference.split(' ').map(Number);
    const widget = after!.context.lookup(PDFRef.of(number!, generation!));
    return widget instanceof PDFDict && String(widget.get(PDFName.of('Subtype'))) === '/Widget' && String(widget.get(PDFName.of('FT'))) === '/Sig';
  };
  const onlyAppends = (previous: PDFArray | undefined, current: PDFArray | undefined): boolean => {
    const [old, now] = [references(previous), references(current)];
    return old.every((item, index) => now[index] === item) && now.slice(old.length).every(isSignatureWidget);
  };
  const array = (dictionary: PDFDict, key: string) => dictionary.lookupMaybe(PDFName.of(key), PDFArray);
  const formReference = String(before!.catalog.get(PDFName.of('AcroForm')) ?? '');

  for (const [reference, previous] of before!.context.enumerateIndirectObjects()) {
    const current = after!.context.lookup(reference);
    if (serialize(previous) === serialize(current)) continue;
    if (!(previous instanceof PDFDict) || !(current instanceof PDFDict) || previous instanceof PDFStream) return false;
    const key = reference.toString();
    if (pages.has(key)) {
      if (without(previous, '/Annots') !== without(current, '/Annots') || !onlyAppends(array(previous, 'Annots'), array(current, 'Annots'))) return false;
    } else if (key === root) {
      if (without(previous, '/AcroForm') !== without(current, '/AcroForm') || (formReference && String(current.get(PDFName.of('AcroForm'))) !== formReference)) return false;
    } else if (key === formReference) {
      if (without(previous, '/Fields', '/SigFlags') !== without(current, '/Fields', '/SigFlags') || !onlyAppends(array(previous, 'Fields'), array(current, 'Fields'))) return false;
    } else return false;
  }
  return true;
}
