-- Salon ekranı (TV) görünümü: Süper Admin çözünürlüğe göre profiller tanımlar (koltuklar alt alta / sütunlu, yazı
-- boyutu, sıradakiler sütunu, satır sayısı, QR). Boşsa varsayılanlar (src/board-layout.ts).
ALTER TABLE "PlatformSetting" ADD COLUMN "boardLayout" JSONB;

-- Ekranın tarayıcıya bildirdiği boyut ("1920x1080"): hangi profilin uygulandığını görmek için
ALTER TABLE "Device" ADD COLUMN "screen" TEXT;
