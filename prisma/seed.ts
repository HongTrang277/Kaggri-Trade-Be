import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import * as argon2 from 'argon2';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { AccountStatus, UserRole } from '../src/generated/prisma/enums.js';

const required = (key: string): string => {
  const value = process.env[key]?.trim();
  if (!value) throw new Error(`${key} is required for seeding`);
  return value;
};

async function seed(): Promise<void> {
  const databaseUrl = required('DATABASE_URL');
  const email = required('ADMIN_EMAIL').toLowerCase();
  const password = required('ADMIN_PASSWORD');
  const fullName = required('ADMIN_FULL_NAME');
  if (password.length < 10) throw new Error('ADMIN_PASSWORD must contain at least 10 characters');
  if (password.startsWith('replace_')) throw new Error('ADMIN_PASSWORD must not use the example placeholder');

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
  try {
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      if (existing.role !== UserRole.ADMIN) {
        throw new Error(`Cannot seed Admin: ${email} belongs to a non-Admin account`);
      }
      console.info(`Admin ${email} already exists; password was not changed.`);
    } else {
      const passwordHash = await argon2.hash(password, {
        type: argon2.argon2id,
        memoryCost: 19_456,
        timeCost: 2,
        parallelism: 1,
      });
      await prisma.user.create({
        data: {
          email,
          passwordHash,
          fullName,
          ...(process.env.ADMIN_PHONE?.trim() ? { phone: process.env.ADMIN_PHONE.trim() } : {}),
          role: UserRole.ADMIN,
          accountStatus: AccountStatus.ACTIVE,
        },
      });
      console.info(`Created Admin ${email}.`);
    }
    const categories: Array<[string, string]> = [
      ['Rau củ', 'vegetables'], ['Trái cây', 'fruits'], ['Gạo và ngũ cốc', 'rice-grains'],
      ['Nấm', 'mushrooms'], ['Gia vị', 'spices'], ['Nông sản khô', 'dried-agricultural-products'],
    ];
    for (const [index, [name, slug]] of categories.entries()) {
      await prisma.category.upsert({ where: { slug }, update: { name, displayOrder: index + 1 }, create: { name, slug, displayOrder: index + 1 } });
    }
    const defaultBudget = BigInt(process.env.DEFAULT_PLATFORM_CREDIT_BUDGET_VND ?? '100000000');
    await prisma.creditBudget.upsert({
      where: { singletonKey: 'GLOBAL' },
      update: {},
      create: {
        singletonKey: 'GLOBAL',
        limitAmountVnd: defaultBudget,
        enabled: true,
        reason: 'Initial demo platform credit budget',
      },
    });
    console.info('Seeded 6 product categories and default CreditBudget idempotently.');
  } finally {
    await prisma.$disconnect();
  }
}

await seed();
