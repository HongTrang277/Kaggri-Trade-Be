-- schema.prisma has listed SEPAY and PAYOS since the PayOS gateway was added, but no migration
-- created them, so saving a PayOS payment attempt failed on every migrated database.
ALTER TYPE "PaymentProviderCode" ADD VALUE IF NOT EXISTS 'SEPAY';
ALTER TYPE "PaymentProviderCode" ADD VALUE IF NOT EXISTS 'PAYOS';
