-- Web Push: aynı tarayıcı birden çok dükkânın (ve aynı dükkânda birden çok müşterinin) bildirimini alabilsin
-- (tekillik müşteri + endpoint), son başarılı gönderim zamanı tutulsun. RLS kuralı (tenant_isolation) tabloda zaten var.

-- DropIndex
DROP INDEX IF EXISTS "PushSubscription_endpoint_key";

-- DropIndex
DROP INDEX IF EXISTS "PushSubscription_customerId_idx";

-- AlterTable
ALTER TABLE "PushSubscription" ADD COLUMN "lastSentAt" TIMESTAMPTZ(3);

-- CreateIndex
CREATE INDEX "PushSubscription_endpoint_idx" ON "PushSubscription"("endpoint");

-- CreateIndex
CREATE UNIQUE INDEX "PushSubscription_customerId_endpoint_key" ON "PushSubscription"("customerId", "endpoint");
