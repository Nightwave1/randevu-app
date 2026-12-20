-- Satır düzeyi güvenlik (RLS): kiracı sızıntısına karşı veritabanı seviyesindeki kilit.
--
-- Kullanım (001'de olduğu gibi):
--   npx prisma migrate dev --create-only --name rls
--   bu dosyanın içeriğini üretilen migration.sql'e yapıştırın, sonra: npx prisma migrate dev
--
-- Kural: uygulama rolü (berber_app) her transaction'ın başında
--   SELECT set_config('app.shop_id', '<shop uuid>', true);
-- çalıştırır (src/tenant.ts bunu yapar). Ayar yoksa kiracı tablolarında hiçbir satır görünmez,
-- yazılamaz. berber_system rolü (BYPASSRLS) ve migration'ları çalıştıran tablo sahibi bu kurallara takılmaz.
--
-- Dosya tekrar çalıştırılabilir: var olan kurallar silinip yeniden kurulur. Rol adı içermez; böylece Prisma'nın gölge veritabanında da sorunsuz çalışır.

-- O anki kiracı. Ayarlanmamışsa NULL döner ve hiçbir satır eşleşmez.
CREATE OR REPLACE FUNCTION app_current_shop() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('app.shop_id', true), '')::uuid $$;

-- 1) Tamamen kiracıya ait tablolar: okuma ve yazma yalnızca kendi dükkânının satırlarında.
DO $rls$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'User', 'Device', 'Staff', 'Service', 'StaffService', 'Customer', 'PushSubscription', 'ShopLogo',
    'WorkingDay', 'WorkingInterval', 'TimeBlock', 'Appointment', 'NotificationJob', 'AuditLog'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING ("shopId" = app_current_shop()) WITH CHECK ("shopId" = app_current_shop())',
      t);
  END LOOP;
END
$rls$;

-- 2) Dükkân kaydı: herkes okuyabilir (müşteri sayfası slug ile dükkânı bulur),
--    yalnızca kendi dükkânını güncelleyebilir. Dükkân açma ve silme Süper Admin'in (berber_system) işidir.
ALTER TABLE "Shop" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS shop_read ON "Shop";
CREATE POLICY shop_read ON "Shop" FOR SELECT USING (true);
DROP POLICY IF EXISTS shop_update ON "Shop";
CREATE POLICY shop_update ON "Shop" FOR UPDATE
  USING (id = app_current_shop()) WITH CHECK (id = app_current_shop());

-- 3) Eski slug yönlendirmeleri: herkes okur, yalnızca kendi dükkânı yazar.
ALTER TABLE "ShopSlugAlias" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS alias_read ON "ShopSlugAlias";
CREATE POLICY alias_read ON "ShopSlugAlias" FOR SELECT USING (true);
DROP POLICY IF EXISTS alias_insert ON "ShopSlugAlias";
CREATE POLICY alias_insert ON "ShopSlugAlias" FOR INSERT WITH CHECK ("shopId" = app_current_shop());
DROP POLICY IF EXISTS alias_update ON "ShopSlugAlias";
CREATE POLICY alias_update ON "ShopSlugAlias" FOR UPDATE
  USING ("shopId" = app_current_shop()) WITH CHECK ("shopId" = app_current_shop());
DROP POLICY IF EXISTS alias_delete ON "ShopSlugAlias";
CREATE POLICY alias_delete ON "ShopSlugAlias" FOR DELETE USING ("shopId" = app_current_shop());

-- 4) Abonelik ve ödemeler: dükkân kendi kaydını yalnızca okur; değişiklikler ödeme sağlayıcısının
--    bildirimiyle ya da Süper Admin'den (berber_system) gelir.
ALTER TABLE "Subscription" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS subscription_read ON "Subscription";
CREATE POLICY subscription_read ON "Subscription" FOR SELECT USING ("shopId" = app_current_shop());
ALTER TABLE "Payment" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS payment_read ON "Payment";
CREATE POLICY payment_read ON "Payment" FOR SELECT USING ("shopId" = app_current_shop());

-- 5) Planlar: herkes okur, yalnızca Süper Admin yazar.
ALTER TABLE "Plan" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS plan_read ON "Plan";
CREATE POLICY plan_read ON "Plan" FOR SELECT USING (true);
