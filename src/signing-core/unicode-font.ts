import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import fontkit from '@cantoo/fontkit';
import type { PDFDocument, PDFFont, PDFPage } from '@cantoo/pdf-lib';
import { rgb } from '@cantoo/pdf-lib';

const FONT_DIRECTORY = 'node_modules/@fontsource/noto-sans/files';
/** Each file only covers part of the alphabet, so a Vietnamese line needs all three. */
const SUBSETS = ['latin', 'vietnamese', 'latin-ext'] as const;

interface FontFace {
  font: PDFFont;
  covers: (codePoint: number) => boolean;
}

export interface TextRun {
  text: string;
  font: PDFFont;
}

/** Noto Sans for Vietnamese text: picks the font file that has each character. */
export class UnicodeFont {
  private constructor(private readonly faces: FontFace[]) {}

  static async embed(document: PDFDocument, weight: 400 | 700 = 400): Promise<UnicodeFont> {
    document.registerFontkit(fontkit);
    const faces: FontFace[] = [];
    for (const subset of SUBSETS) {
      const bytes = await readFile(resolve(FONT_DIRECTORY, `noto-sans-${subset}-${weight}-normal.woff`));
      const coverage = fontkit.create(bytes) as unknown as { hasGlyphForCodePoint(codePoint: number): boolean };
      faces.push({
        font: await document.embedFont(bytes, { subset: true }),
        covers: (codePoint) => coverage.hasGlyphForCodePoint(codePoint),
      });
    }
    return new UnicodeFont(faces);
  }

  runs(text: string): TextRun[] {
    const runs: TextRun[] = [];
    for (const char of text.normalize('NFC').replace(/[\t\r\n]/g, ' ')) {
      const codePoint = char.codePointAt(0)!;
      const face = this.faces.find((item) => item.covers(codePoint));
      const font = face?.font ?? this.faces[0]!.font;
      const printable = face ? char : '?';
      const last = runs.at(-1);
      if (last?.font === font) last.text += printable;
      else runs.push({ font, text: printable });
    }
    return runs;
  }

  width(text: string, size: number): number {
    return this.runs(text).reduce((total, run) => total + run.font.widthOfTextAtSize(run.text, size), 0);
  }

  wrap(text: string, size: number, maxWidth: number): string[] {
    const lines: string[] = [];
    let line = '';
    for (const word of text.split(/\s+/).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      if (this.width(candidate, size) <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      line = '';
      // A single word wider than the column (hashes, URLs) is split by character.
      for (const char of word) {
        if (line && this.width(line + char, size) > maxWidth) {
          lines.push(line);
          line = '';
        }
        line += char;
      }
    }
    if (line || !lines.length) lines.push(line);
    return lines;
  }

  draw(page: PDFPage, text: string, x: number, y: number, size: number, color = rgb(0.1, 0.1, 0.1)): void {
    let cursor = x;
    for (const run of this.runs(text)) {
      page.drawText(run.text, { x: cursor, y, size, font: run.font, color });
      cursor += run.font.widthOfTextAtSize(run.text, size);
    }
  }
}
