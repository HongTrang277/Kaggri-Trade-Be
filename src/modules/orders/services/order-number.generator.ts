import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';

@Injectable()
export class OrderNumberGenerator {
  generateParentOrderNumber(): string {
    const dateStr = this.getDatePrefix();
    const suffix = randomBytes(3).toString('hex').toUpperCase(); // 6 chars
    return `PO-${dateStr}-${suffix}`;
  }

  generateVendorOrderNumber(parentOrderNumber: string, index: number): string {
    const indexStr = String(index + 1).padStart(2, '0');
    const base = parentOrderNumber.replace(/^PO-/, 'VO-');
    return `${base}-${indexStr}`;
  }

  private getDatePrefix(): string {
    const now = new Date();
    const y = now.getUTCFullYear();
    const m = String(now.getUTCMonth() + 1).padStart(2, '0');
    const d = String(now.getUTCDate()).padStart(2, '0');
    return `${y}${m}${d}`;
  }
}
