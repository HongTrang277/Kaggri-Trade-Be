import { PDFDocument, type PDFPage, rgb } from '@cantoo/pdf-lib';
import type { Rectangle } from './pdf-signature.js';
import { UnicodeFont } from './unicode-font.js';

export type DocumentBlock =
  | { kind: 'title' | 'heading' | 'text' | 'item'; text: string }
  | { kind: 'row'; label: string; value: string }
  | { kind: 'space' };

export type SignerSlot = 'VENDOR' | 'PLATFORM';

/** Both boxes are drawn before anyone signs: adding a page later would break the first signature. */
export const SIGNATURE_SLOTS: Record<SignerSlot, { fieldName: string; rectangle: Rectangle; heading: string }> = {
  VENDOR: { fieldName: 'VendorSignature', rectangle: [45, 560, 285, 670], heading: 'Nhà cung cấp (ký trước)' },
  PLATFORM: { fieldName: 'PlatformSignature', rectangle: [310, 560, 550, 670], heading: 'Đại diện Kaggri (ký sau)' },
};

const PAGE = { width: 595, height: 842, margin: 45, bottom: 60 } as const;
const STYLE = {
  title: { size: 16, before: 0, after: 10, bold: true },
  heading: { size: 12, before: 10, after: 4, bold: true },
  text: { size: 10, before: 0, after: 4, bold: false },
  item: { size: 10, before: 0, after: 3, bold: false },
} as const;

/** Reads the small Markdown subset used by the agreement template. */
export function markdownBlocks(markdown: string): DocumentBlock[] {
  return markdown.split(/\r?\n/).map((raw): DocumentBlock => {
    const line = raw.replaceAll('**', '').trim();
    if (!line) return { kind: 'space' };
    if (line.startsWith('# ')) return { kind: 'title', text: line.slice(2) };
    if (line.startsWith('## ')) return { kind: 'heading', text: line.slice(3) };
    if (line.startsWith('- ')) return { kind: 'item', text: line.slice(2) };
    return { kind: 'text', text: line };
  });
}

/** Renders the document and adds the signature page as the last page. */
export async function renderSignableDocument(input: { title: string; reference: string; blocks: DocumentBlock[] }): Promise<Buffer> {
  const document = await PDFDocument.create();
  document.setTitle(`${input.title} ${input.reference}`);
  document.setProducer('Kaggri-Trade');
  const regular = await UnicodeFont.embed(document, 400);
  const bold = await UnicodeFont.embed(document, 700);
  const width = PAGE.width - PAGE.margin * 2;
  let page: PDFPage = document.addPage([PAGE.width, PAGE.height]);
  let y: number = PAGE.height - PAGE.margin - 10;
  const line = (font: UnicodeFont, text: string, x: number, size: number) => {
    if (y < PAGE.bottom) {
      page = document.addPage([PAGE.width, PAGE.height]);
      y = PAGE.height - PAGE.margin - 10;
    }
    font.draw(page, text, x, y, size);
  };

  for (const block of input.blocks) {
    if (block.kind === 'space') {
      y -= 6;
    } else if (block.kind === 'row') {
      const values = regular.wrap(block.value, 10, width - 190);
      for (const [index, text] of values.entries()) {
        line(regular, text, PAGE.margin + 190, 10);
        if (index === 0) bold.draw(page, block.label, PAGE.margin, y, 10);
        y -= 15;
      }
    } else {
      const style = STYLE[block.kind];
      const font = style.bold ? bold : regular;
      const indent = block.kind === 'item' ? 14 : 0;
      y -= style.before;
      for (const [index, text] of font.wrap(block.text, style.size, width - indent).entries()) {
        line(font, text, PAGE.margin + indent, style.size);
        if (block.kind === 'item' && index === 0) regular.draw(page, '•', PAGE.margin + 2, y, style.size);
        y -= style.size + 5;
      }
      y -= style.after;
    }
  }

  const signing = document.addPage([PAGE.width, PAGE.height]);
  bold.draw(signing, 'TRANG CHỮ KÝ SỐ', PAGE.margin, 780, 16);
  regular.draw(signing, `${input.title} – ${input.reference}`, PAGE.margin, 757, 10);
  let noteY = 735;
  for (const text of regular.wrap('Hai bên ký số trực tiếp vào tệp PDF này. Mỗi chữ ký bảo vệ toàn bộ nội dung tại thời điểm ký; mọi thay đổi sau đó đều bị phát hiện khi kiểm tra.', 9, width)) {
    regular.draw(signing, text, PAGE.margin, noteY, 9);
    noteY -= 13;
  }
  for (const slot of Object.values(SIGNATURE_SLOTS)) {
    const [x1, y1, x2, y2] = slot.rectangle;
    bold.draw(signing, slot.heading, x1, y2 + 8, 10);
    signing.drawRectangle({ x: x1, y: y1, width: x2 - x1, height: y2 - y1, borderColor: rgb(0.7, 0.78, 0.72), borderWidth: 0.8 });
    regular.draw(signing, 'Chưa ký', x1 + 8, y2 - 18, 9, rgb(0.55, 0.55, 0.55));
  }
  for (const [index, text] of [
    'Kiểm tra chữ ký: dùng chức năng "Kiểm tra tài liệu" trên Kaggri-Trade hoặc bảng chữ ký của trình đọc PDF.',
    'Chứng thư số do CA thử nghiệm của đồ án cấp, không thay thế chứng thư của tổ chức được cấp phép.',
  ].entries()) regular.draw(signing, text, PAGE.margin, 530 - index * 14, 8, rgb(0.35, 0.35, 0.35));

  return Buffer.from(await document.save({ useObjectStreams: false }));
}
