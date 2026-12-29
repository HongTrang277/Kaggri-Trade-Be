CREATE TABLE "in_app_notifications" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "title" VARCHAR(150) NOT NULL,
    "message" VARCHAR(1000) NOT NULL,
    "type" VARCHAR(50) NOT NULL,
    "orderId" UUID,
    "dedupeKey" VARCHAR(160),
    "readAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "in_app_notifications_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "in_app_notifications_dedupeKey_key" ON "in_app_notifications"("dedupeKey");
CREATE INDEX "in_app_notifications_userId_readAt_createdAt_idx" ON "in_app_notifications"("userId", "readAt", "createdAt");
CREATE INDEX "in_app_notifications_orderId_createdAt_idx" ON "in_app_notifications"("orderId", "createdAt");

ALTER TABLE "in_app_notifications"
ADD CONSTRAINT "in_app_notifications_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
