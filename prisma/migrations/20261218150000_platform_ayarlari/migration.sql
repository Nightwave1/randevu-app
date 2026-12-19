-- Platform geneli ayarlar: tek satır. Süper Admin → Sistem'den değişir.
CREATE TABLE "PlatformSetting" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "phoneVerification" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlatformSetting_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PlatformSetting_tek_satir" CHECK ("id" = 1)
);

-- Müşteri doğrulama kodu şimdilik kapalı: randevu için ad ve telefon yeter
INSERT INTO "PlatformSetting" ("id", "phoneVerification") VALUES (1, false);

-- Dükkâna ait değil: RLS açık ve politika yok; uygulama kullanıcısı (berber_app) göremez,
-- yalnızca sistem kullanıcısı (BYPASSRLS) okur / yazar.
ALTER TABLE "PlatformSetting" ENABLE ROW LEVEL SECURITY;
