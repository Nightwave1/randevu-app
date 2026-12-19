-- CreateTable
CREATE TABLE "OtpCode" (
    "id" UUID NOT NULL,
    "shopId" UUID NOT NULL,
    "phone" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "consumedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OtpCode_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OtpCode_shopId_phone_createdAt_idx" ON "OtpCode"("shopId", "phone", "createdAt");

-- AddForeignKey
ALTER TABLE "OtpCode" ADD CONSTRAINT "OtpCode_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Satır düzeyi güvenlik: kodlar yalnızca kendi dükkânının bağlamında okunur ve yazılır.
ALTER TABLE "OtpCode" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "OtpCode";
CREATE POLICY tenant_isolation ON "OtpCode"
  USING ("shopId" = app_current_shop()) WITH CHECK ("shopId" = app_current_shop());
