import type { UserRole } from '../../generated/prisma/enums.js';

export const ASSISTANT_LIMITS = {
  rounds: 3, calls: 6, history: 8, output: 1024, timeout: 30_000,
  rpm: 15, tpm: 250_000,
} as const;
export const ASSISTANT_MODEL = 'gemini-3.1-flash-lite';
export interface AssistantContext {
  page?: string;
  checkoutQuoteId?: string;
  productSlug?: string;
}
export interface AssistantCard {
  type: 'TABLE' | 'PRODUCTS' | 'FORECAST' | 'KNOWLEDGE';
  title: string;
  rows: Record<string, unknown>[];
  source: string;
  retrievedAt: string;
  route?: string | undefined;
  note?: string | undefined;
}
export interface AssistantTool {
  name: string;
  roles: UserRole[];
  description: string;
  args: Record<string, { type: 'STRING' | 'NUMBER'; description: string }>;
  required?: string[];
}
export const ALL_ROLES: UserRole[] = ['BUYER', 'VENDOR', 'ADMIN'];
export function normalizeVietnamese(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/gi,'d').toLowerCase();
}
export function redact(s: string): string {
  return s.replace(/\bAIza[\w-]{20,}\b/g, '[API key]').replace(/\beyJ[\w.-]{30,}\b/g, '[token]')
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[email]')
    .replace(/\b\d{9,16}\b/g, '[số riêng tư]');
}
