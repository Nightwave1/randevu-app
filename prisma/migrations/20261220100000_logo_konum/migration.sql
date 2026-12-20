-- Dükkân logosu: berber panelinden yüklenir, veritabanında durur (dosya sunucusu gerekmez). Adresi /public/logos/<id>;
-- her yüklemede yeni id verilir, böylece tarayıcılar eski logoyu önbellekten göstermez. Dükkân başına bir logo.
CREATE TABLE "ShopLogo" (
    "id" UUID NOT NULL,
    "shopId" UUID NOT NULL,
    "mime" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShopLogo_pkey" PRIMARY KEY ("id"),
    -- SVG kabul edilmez (içine betik konabilir); yalnızca piksel resimleri
    CONSTRAINT "ShopLogo_tur" CHECK ("mime" IN ('image/png', 'image/jpeg', 'image/webp')),
    CONSTRAINT "ShopLogo_boyut" CHECK (octet_length("bytes") BETWEEN 1 AND 524288)
);
CREATE UNIQUE INDEX "ShopLogo_shopId_key" ON "ShopLogo"("shopId");
ALTER TABLE "ShopLogo" ADD CONSTRAINT "ShopLogo_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Kiracı yalıtımı (002_rls.sql ile aynı kural). Müşteri sayfası logoyu sistem kullanıcısıyla id'den okur.
ALTER TABLE "ShopLogo" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "ShopLogo";
CREATE POLICY tenant_isolation ON "ShopLogo" USING ("shopId" = app_current_shop()) WITH CHECK ("shopId" = app_current_shop());

-- Dükkânın haritadaki yeri (Google Haritalar): müşteri sayfasında harita, "Yol tarifi al" ve "Haritada aç".
-- mapsUrl: berberin yapıştırdığı Google Haritalar bağlantısı (dükkânın Google'daki sayfasını açar); yoksa koordinat kullanılır.
ALTER TABLE "Shop" ADD COLUMN "latitude" DOUBLE PRECISION, ADD COLUMN "longitude" DOUBLE PRECISION, ADD COLUMN "mapsUrl" TEXT;
ALTER TABLE "Shop" ADD CONSTRAINT "Shop_konum" CHECK (
  ("latitude" IS NULL) = ("longitude" IS NULL)
  AND ("latitude" IS NULL OR ("latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180))
);
ALTER TABLE "Shop" ADD CONSTRAINT "Shop_harita_baglantisi" CHECK (
  "mapsUrl" IS NULL OR ("latitude" IS NOT NULL AND length("mapsUrl") <= 500 AND "mapsUrl" LIKE 'https://%')
);
