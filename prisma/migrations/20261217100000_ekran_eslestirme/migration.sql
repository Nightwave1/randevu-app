-- CreateTable
CREATE TABLE "DevicePairing" (
    "id" UUID NOT NULL,
    "codeHash" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "shopId" UUID,
    "deviceId" UUID,
    "claimedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DevicePairing_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DevicePairing_codeHash_key" ON "DevicePairing"("codeHash");

-- CreateIndex
CREATE UNIQUE INDEX "DevicePairing_tokenHash_key" ON "DevicePairing"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "DevicePairing_deviceId_key" ON "DevicePairing"("deviceId");

-- CreateIndex
CREATE INDEX "DevicePairing_expiresAt_idx" ON "DevicePairing"("expiresAt");

-- Dükkân henüz bilinmediği için kiracı politikası yok: RLS açık ve politika olmadığından
-- uygulama kullanıcısı (berber_app) hiçbir satırı göremez; yalnızca sistem kullanıcısı (BYPASSRLS) erişir.
ALTER TABLE "DevicePairing" ENABLE ROW LEVEL SECURITY;
