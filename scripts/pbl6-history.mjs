import pg from 'pg';
import { parse } from 'dotenv';
import { readFileSync } from 'node:fs';

const config = parse(readFileSync('.env.pbl6-demo'));
const url = new URL(config.DATABASE_URL);
if (url.host !== '127.0.0.1:55436' || url.pathname !== '/kaggri_pbl6_demo' || url.search ||
    config.DEMO_FIXTURES_ENABLED !== 'true' || config.PAYMENT_PROVIDER !== 'MOCK') throw Error('Demo only');

// Only completed full-payment fixtures have no credit deadlines or refund scenarios.
// Keep elapsed times within each trade AND guarantee upstream seed entities precede every order.
const db = new pg.Client({ connectionString: url.href });
await db.connect();
try {
  await db.query('BEGIN');
  await db.query('SELECT pg_advisory_xact_lock(55436)');
  await db.query(`CREATE TABLE IF NOT EXISTS pbl6_history (
    order_id uuid PRIMARY KEY REFERENCES parent_orders(id), days_back integer NOT NULL
  )`);
  await db.query(`CREATE TEMP TABLE demo_dates ON COMMIT DROP AS
    SELECT p.id AS parent, p."checkoutQuoteId" AS quote, v.id AS child, pay.id AS payment,
      (1 + (substring(r."idempotencyKey" from '[0-9]+$')::int - 35) % 89) AS days_back
    FROM order_idempotency_records r
    JOIN parent_orders p ON p.id=r."parentOrderId"
    JOIN users u ON u.id=p."buyerId"
    JOIN vendor_orders v ON v."parentOrderId"=p.id
    JOIN payments pay ON pay."parentOrderId"=p.id
    WHERE r."idempotencyKey" ~ '^pbl6-order-(3[5-9]|[4-9][0-9]|1[0-3][0-9]|14[0-4])$'
      AND u.email ~ '^buyer[0-9]+@pbl6[.]example$'
      AND p.status='COMPLETED' AND p."paymentMode"='FULL_PAYMENT'
      AND NOT EXISTS (SELECT 1 FROM pbl6_history h WHERE h.order_id=p.id)
      AND NOT EXISTS (SELECT 1 FROM payment_refunds f WHERE f."paymentId"=pay.id)
      AND NOT EXISTS (SELECT 1 FROM receivables ar WHERE ar."vendorOrderId"=v.id)
      AND NOT EXISTS (SELECT 1 FROM payables ap JOIN settlement_items i ON i."payableId"=ap.id WHERE ap."vendorOrderId"=v.id)`);

  const shifts = [
    ['checkout_quotes', 'id=d.quote', 'createdAt expiresAt consumedAt'],
    ['checkout_quote_items', '"quoteId"=d.quote', 'sourceCartItemUpdatedAt'],
    ['parent_orders', 'id=d.parent', 'createdAt updatedAt paymentExpiresAt confirmationExpiresAt'],
    ['vendor_orders', 'id=d.child', 'createdAt updatedAt confirmedAt shippedAt deliveredAt acceptedAt'],
    ['order_status_history', '"parentOrderId"=d.parent', 'createdAt'],
    ['order_idempotency_records', '"parentOrderId"=d.parent', 'createdAt'],
    ['inventory_reservations', '"orderItemId" IN (SELECT id FROM order_items WHERE "vendorOrderId"=d.child)', 'createdAt expiresAt releasedAt consumedAt'],
    ['payments', 'id=d.payment', 'createdAt updatedAt paidAt'],
    ['payment_attempts', '"paymentId"=d.payment', 'createdAt updatedAt expiresAt completedAt'],
    ['payment_allocations', '"paymentId"=d.payment', 'createdAt'],
    ['payment_transactions', '"paymentId"=d.payment', 'recordedAt occurredAt'],
    ['payment_events', '"paymentId"=d.payment', 'occurredAt processedAt receivedAt'],
    ['collection_lots', '"vendorOrderId"=d.child', 'createdAt updatedAt receivedAt'],
    ['collection_ledger', '"lotId" IN (SELECT id FROM collection_lots WHERE "vendorOrderId"=d.child)', 'createdAt occurredAt'],
    ['payables', '"vendorOrderId"=d.child', 'createdAt updatedAt recognizedAt eligibleAt dueAt'],
    ['debt_ledger_entries', '"payableId" IN (SELECT id FROM payables WHERE "vendorOrderId"=d.child)', 'createdAt effectiveAt'],
  ];
  for (const [table, where, fields] of shifts) {
    const assignments = fields.split(' ').map((key) => `"${key}" = "${key}" - d.days_back * interval '1 day'`);
    await db.query(`UPDATE ${table} SET ${assignments.join(', ')} FROM demo_dates d WHERE ${where}`);
  }
  const result = await db.query('INSERT INTO pbl6_history SELECT parent,days_back FROM demo_dates');

  // Unified timeline guard: ensure seed users, vendors, products, revisions & initial stock strictly precede earliest seed order
  const { rows: minRows } = await db.query(`
    SELECT MIN(po."createdAt") AS min_seed_order_at
    FROM parent_orders po
    JOIN order_idempotency_records r ON r."parentOrderId" = po.id
    WHERE r."idempotencyKey" ~ '^pbl6-(order|v2-order)-'
  `);
  const minSeedAt = minRows[0]?.min_seed_order_at;
  if (minSeedAt) {
    await db.query(`
      UPDATE users SET "createdAt" = LEAST("createdAt", $1::timestamptz - interval '30 days')
      WHERE email ~ '^(buyer[0-9]+@pbl6[.]example|vendor[0-9]+@example[.]com|admin@pbl6[.]example|operations@pbl6[.]example)$'
    `, [minSeedAt]);
    await db.query(`
      UPDATE vendor_profiles vp SET "createdAt" = LEAST(vp."createdAt", $1::timestamptz - interval '28 days')
      FROM users u WHERE u.id = vp."userId" AND u.email ~ '^vendor[0-9]+@example[.]com$'
    `, [minSeedAt]);
    await db.query(`
      UPDATE vendor_applications va
      SET "createdAt" = LEAST(va."createdAt", $1::timestamptz - interval '27 days'),
          "submittedAt" = CASE WHEN va."submittedAt" IS NOT NULL THEN LEAST(va."submittedAt", $1::timestamptz - interval '26 days') ELSE NULL END,
          "approvedAt" = CASE WHEN va."approvedAt" IS NOT NULL THEN LEAST(va."approvedAt", $1::timestamptz - interval '25 days') ELSE NULL END
      FROM vendor_profiles vp JOIN users u ON u.id = vp."userId"
      WHERE va."vendorId" = vp.id AND u.email ~ '^vendor[0-9]+@example[.]com$'
    `, [minSeedAt]);
    await db.query(`
      UPDATE vendor_agreements ag
      SET "createdAt" = LEAST(ag."createdAt", $1::timestamptz - interval '24 days'),
          "effectiveFrom" = CASE WHEN ag."effectiveFrom" IS NOT NULL THEN LEAST(ag."effectiveFrom", $1::timestamptz - interval '23 days') ELSE NULL END,
          "finalizedAt" = CASE WHEN ag."finalizedAt" IS NOT NULL THEN LEAST(ag."finalizedAt", $1::timestamptz - interval '23 days') ELSE NULL END
      FROM vendor_profiles vp JOIN users u ON u.id = vp."userId"
      WHERE ag."vendorId" = vp.id AND u.email ~ '^vendor[0-9]+@example[.]com$'
        -- The signing time is inside the signed PDF, so digitally signed agreements keep their real dates.
        AND NOT EXISTS (SELECT 1 FROM signing_documents sd WHERE sd."vendorAgreementId" = ag.id)
    `, [minSeedAt]);
    await db.query(`
      UPDATE products SET "createdAt" = LEAST("createdAt", $1::timestamptz - interval '20 days')
      WHERE "importKey" LIKE 'pbl6:%' OR "importKey" LIKE 'pbl6-v2:%'
    `, [minSeedAt]);
    await db.query(`
      UPDATE product_revisions pr
      SET "createdAt" = LEAST(pr."createdAt", $1::timestamptz - interval '19 days'),
          "submittedAt" = CASE WHEN pr."submittedAt" IS NOT NULL THEN LEAST(pr."submittedAt", $1::timestamptz - interval '18 days') ELSE NULL END,
          "approvedAt" = CASE WHEN pr."approvedAt" IS NOT NULL THEN LEAST(pr."approvedAt", $1::timestamptz - interval '17 days') ELSE NULL END
      FROM products p
      WHERE pr."productId" = p.id AND (p."importKey" LIKE 'pbl6:%' OR p."importKey" LIKE 'pbl6-v2:%')
    `, [minSeedAt]);
    await db.query(`
      UPDATE product_reviews rv
      SET "createdAt" = LEAST(rv."createdAt", $1::timestamptz - interval '17 days')
      FROM products p
      WHERE rv."productId" = p.id AND (p."importKey" LIKE 'pbl6:%' OR p."importKey" LIKE 'pbl6-v2:%')
    `, [minSeedAt]);
  }

  await db.query('COMMIT');
  console.info('Historical fixtures:', result.rowCount);
} catch (error) {
  await db.query('ROLLBACK');
  throw error;
} finally {
  await db.end();
}
