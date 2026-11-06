import { deflateSync } from 'node:zlib';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

// Deterministic synthetic illustration, identical to the original base-demo PNG.
export function createDemoPng() {
  const width = 320; const height = 180; const pixels = Buffer.alloc((width * 4 + 1) * height);
  const letters = ['11110/10001/10001/10001/10001/10001/11110', '11111/10000/10000/11110/10000/10000/11111', '10001/11011/10101/10101/10001/10001/10001', '01110/10001/10001/10001/10001/10001/01110'].map(v => v.split('/'));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * (width * 4 + 1) + 1 + x * 4;
    const gx = Math.floor((x - 64) / 8); const gy = Math.floor((y - 60) / 8);
    const white = gx >= 0 && gy >= 0 && gy < 7 && gx < 24 && letters[Math.floor(gx / 6)]?.[gy]?.[gx % 6] === '1';
    pixels[i] = white ? 255 : 18; pixels[i + 1] = white ? 255 : 105; pixels[i + 2] = white ? 255 : 83; pixels[i + 3] = 255;
  }
  const chunk = (name, data) => {
    const payload = Buffer.concat([Buffer.from(name), data]); let crc = 0xffffffff;
    for (const byte of payload) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0); }
    const size = Buffer.alloc(4); size.writeUInt32BE(data.length); const checksum = Buffer.alloc(4); checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([size, payload, checksum]);
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

export async function createDemoDocument() {
  const pdf = await PDFDocument.create(); const page = pdf.addPage(); const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('DEMO FIXTURE - NO LEGAL VALIDITY', { x: 40, y: 750, size: 20, font, color: rgb(0.8, 0, 0) });
  page.drawText('Synthetic onboarding evidence for isolated API development only.', { x: 40, y: 710, size: 12, font });
  return Buffer.from(await pdf.save());
}
