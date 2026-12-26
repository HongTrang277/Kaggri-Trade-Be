import { createHash } from 'node:crypto';
import {
  PDFArray, PDFDict, PDFDocument, PDFHexString, PDFInvalidObject, PDFName, PDFNumber, PDFRef, PDFString,
} from '@cantoo/pdf-lib';
import { UnicodeFont } from './unicode-font.js';

/** Room for the CMS structure: two certificates and an RSA signature need about 3 KB. */
const CONTENTS_BYTES = 8192;
const NUMBER_WIDTH = 10;
const SUB_FILTER = 'ETSI.CAdES.detached';

export type ByteRange = [number, number, number, number];
export type Rectangle = [number, number, number, number];

export interface PrepareSignatureInput {
  pdf: Buffer;
  fieldName: string;
  pageIndex: number;
  rectangle: Rectangle;
  /** Lines shown inside the signature box. */
  appearance: string[];
  signerName: string;
  reason: string;
  signingTime: Date;
}

export interface PreparedSignature {
  /** Final file with a zero-filled gap where the signature goes. */
  pdf: Buffer;
  byteRange: ByteRange;
  digest: Buffer;
}

const pdfDate = (date: Date): string => {
  const iso = date.toISOString();
  return `D:${iso.slice(0, 19).replace(/[-:T]/g, '')}Z`;
};
const unicode = (text: string): string => PDFHexString.fromText(text).toString();

export function digestByteRange(pdf: Buffer, [start, length, resume, rest]: ByteRange): Buffer {
  return createHash('sha256').update(pdf.subarray(start, start + length)).update(pdf.subarray(resume, resume + rest)).digest();
}

export async function countPages(pdf: Buffer): Promise<number> {
  return (await PDFDocument.load(pdf, { updateMetadata: false })).getPageCount();
}

async function drawAppearance(document: PDFDocument, rectangle: Rectangle, lines: string[]): Promise<PDFRef> {
  const [width, height] = [rectangle[2] - rectangle[0], rectangle[3] - rectangle[1]];
  const font = await UnicodeFont.embed(document);
  const resources = document.context.obj({}) as PDFDict;
  const operators = [`q 0.05 0.38 0.23 RG 0.95 0.98 0.96 rg 1 w 0.5 0.5 ${width - 1} ${height - 1} re B Q`];
  let y = height - 16;
  for (const [index, source] of lines.entries()) {
    const size = index === 0 ? 9 : 8;
    for (const line of font.wrap(source, size, width - 16)) {
      if (y < 6) break;
      let x = 8;
      for (const run of font.runs(line)) {
        const fontKey = `F${run.font.ref.objectNumber}`; // the three font files share one PostScript name
        resources.set(PDFName.of(fontKey), run.font.ref);
        operators.push(`BT 0.05 0.25 0.16 rg /${fontKey} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td ${run.font.encodeText(run.text).toString()} Tj ET`);
        x += run.font.widthOfTextAtSize(run.text, size);
      }
      y -= size + 4;
    }
  }
  return document.context.register(document.context.flateStream(operators.join('\n'), {
    Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [0, 0, width, height], Resources: { Font: resources },
  }));
}

/**
 * Appends a signature field to the end of the file. Existing bytes are copied unchanged,
 * so signatures already in the file stay valid.
 */
export async function prepareSignature(input: PrepareSignatureInput): Promise<PreparedSignature> {
  const document = await PDFDocument.load(input.pdf, { updateMetadata: false });
  const snapshot = document.takeSnapshot();
  const page = document.getPages()[input.pageIndex];
  if (!page) throw new Error('Signature page does not exist');
  const { context, catalog } = document;

  const gap = '0'.repeat(CONTENTS_BYTES * 2);
  const range = `[0 ${Array<string>(3).fill('*'.repeat(NUMBER_WIDTH)).join(' ')}]`;
  const signature = context.register(PDFInvalidObject.of(Buffer.from([
    `<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /${SUB_FILTER}`,
    `/ByteRange ${range}`,
    `/Contents <${gap}>`,
    `/M (${pdfDate(input.signingTime)})`,
    `/Name ${unicode(input.signerName)}`,
    `/Reason ${unicode(input.reason)} >>`,
  ].join('\n'), 'latin1')));

  const widget = context.register(context.obj({
    Type: 'Annot', Subtype: 'Widget', FT: 'Sig', Rect: input.rectangle, V: signature,
    T: PDFString.of(input.fieldName), F: 132, P: page.ref,
    AP: { N: await drawAppearance(document, input.rectangle, input.appearance) },
  }));

  const annotationsEntry = page.node.get(PDFName.of('Annots'));
  const annotations = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  if (annotations) {
    annotations.push(widget);
    if (annotationsEntry instanceof PDFRef) snapshot.markRefForSave(annotationsEntry);
  } else page.node.set(PDFName.of('Annots'), context.obj([widget]));
  snapshot.markRefForSave(page.ref);

  const formEntry = catalog.get(PDFName.of('AcroForm'));
  let form = catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
  if (!form) {
    form = context.obj({ Fields: [] }) as PDFDict;
    catalog.set(PDFName.of('AcroForm'), context.register(form));
    snapshot.markRefForSave(context.trailerInfo.Root as PDFRef);
  } else snapshot.markRefForSave(formEntry instanceof PDFRef ? formEntry : (context.trailerInfo.Root as PDFRef));
  const fieldsEntry = form.get(PDFName.of('Fields'));
  const fields = form.lookupMaybe(PDFName.of('Fields'), PDFArray);
  if (fields) {
    fields.push(widget);
    if (fieldsEntry instanceof PDFRef) snapshot.markRefForSave(fieldsEntry);
  } else form.set(PDFName.of('Fields'), context.obj([widget]));
  form.set(PDFName.of('SigFlags'), PDFNumber.of(3)); // SignaturesExist + AppendOnly

  const increment = Buffer.from(await document.saveIncremental(snapshot, { useObjectStreams: false }));
  const pdf = Buffer.concat([input.pdf, increment]);

  const contents = pdf.indexOf(`/Contents <${gap}>`, input.pdf.length, 'latin1') + '/Contents '.length;
  const rangePosition = pdf.indexOf(`/ByteRange ${range}`, input.pdf.length, 'latin1') + '/ByteRange '.length;
  if (contents < input.pdf.length || rangePosition < input.pdf.length) throw new Error('Signature placeholder was not written');
  const resume = contents + gap.length + 2;
  const byteRange: ByteRange = [0, contents, resume, pdf.length - resume];
  pdf.write(`[${byteRange.join(' ')}]`.padEnd(range.length, ' '), rangePosition, 'latin1');
  return { pdf, byteRange, digest: digestByteRange(pdf, byteRange) };
}

/** Writes the CMS structure into the gap left by `prepareSignature`. */
export function embedSignature(prepared: Buffer, byteRange: ByteRange, cms: Buffer): Buffer {
  const start = byteRange[1] + 1;
  const size = byteRange[2] - byteRange[1] - 2;
  if (cms.length * 2 > size) throw new Error('Signature does not fit in the reserved space');
  const pdf = Buffer.from(prepared);
  pdf.write(cms.toString('hex').padEnd(size, '0'), start, 'latin1');
  return pdf;
}

export interface EmbeddedSignature {
  fieldName: string;
  byteRange: ByteRange;
  cms: Buffer;
  signedAt: Date | null;
  reason: string;
}

const readText = (value: unknown): string => (value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : '');

/** Lists signatures in signing order. Throws when a signature dictionary is malformed. */
export async function readSignatures(pdf: Buffer): Promise<EmbeddedSignature[]> {
  const document = await PDFDocument.load(pdf, { updateMetadata: false });
  const fields = document.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict)?.lookupMaybe(PDFName.of('Fields'), PDFArray);
  const signatures: EmbeddedSignature[] = [];
  for (let index = 0; index < (fields?.size() ?? 0); index += 1) {
    const field = fields!.lookupMaybe(index, PDFDict);
    if (field?.lookupMaybe(PDFName.of('FT'), PDFName)?.asString() !== '/Sig') continue;
    const value = field.lookupMaybe(PDFName.of('V'), PDFDict);
    if (!value) continue; // an empty field that nobody signed
    const range = value.lookup(PDFName.of('ByteRange'), PDFArray).asArray().map((item) => (item instanceof PDFNumber ? item.asNumber() : NaN));
    const contents = value.lookup(PDFName.of('Contents'));
    const [start, length, resume, rest] = range;
    const wellFormed = range.length === 4 && range.every((item) => Number.isSafeInteger(item) && item >= 0)
      && start === 0 && resume! > length! && resume! + rest! <= pdf.length;
    // The gap must hold exactly this signature value, otherwise unsigned bytes could hide in it.
    const gap = wellFormed ? pdf.toString('latin1', length, resume) : '';
    if (!(contents instanceof PDFHexString) || !/^<[0-9a-fA-F]+>$/.test(gap) || gap.slice(1, -1).toLowerCase() !== contents.asString().toLowerCase()) {
      throw new Error('Malformed signature');
    }
    const date = value.lookupMaybe(PDFName.of('M'), PDFString);
    signatures.push({
      fieldName: readText(field.lookup(PDFName.of('T'))),
      byteRange: range as ByteRange,
      cms: Buffer.from(gap.slice(1, -1), 'hex'),
      signedAt: date ? date.decodeDate() : null,
      reason: readText(value.lookup(PDFName.of('Reason'))),
    });
  }
  return signatures.sort((a, b) => a.byteRange[2] + a.byteRange[3] - b.byteRange[2] - b.byteRange[3]);
}
