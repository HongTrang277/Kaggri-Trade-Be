import dotenv from 'dotenv';
dotenv.config();
import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

async function migrate() {
  const client = await pool.connect();
  try {
    console.log('Running ALTER TABLE statements on Neon DB...');
    await client.query(`
      ALTER TABLE product_images ALTER COLUMN "storageKey" TYPE VARCHAR(1000);
      ALTER TABLE vendor_profiles ADD COLUMN IF NOT EXISTS "logoUrl" VARCHAR(1000);
      ALTER TABLE vendor_profiles ADD COLUMN IF NOT EXISTS "coverImageUrl" VARCHAR(1000);
      ALTER TABLE vendor_applications ADD COLUMN IF NOT EXISTS "logoUrl" VARCHAR(1000);
      ALTER TABLE vendor_applications ADD COLUMN IF NOT EXISTS "coverImageUrl" VARCHAR(1000);
    `);
    console.log('Migration completed successfully!');
  } finally {
    client.release();
    await pool.end();
  }
}

migrate().catch(err => {
  console.error('Migration failed:', err);
  process.exit(1);
});
