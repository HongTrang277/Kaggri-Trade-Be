import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    // A syntactically valid fallback lets `prisma generate` run during npm install.
    // Migrations use the direct URL; application traffic uses the pooled DATABASE_URL.
    url:
      process.env.DIRECT_URL ??
      process.env.DATABASE_URL ??
      'postgresql://invalid:invalid@localhost:5432/invalid',
  },
});
