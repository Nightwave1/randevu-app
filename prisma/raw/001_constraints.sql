-- Prisma şemasının ifade edemediği veri bütünlüğü kuralları.
--
-- Kullanım:
--   npx prisma migrate dev --create-only --name constraints   -- boş bir migration üretir
--   bu dosyanın içeriğini üretilen migration.sql'e yapıştırın, sonra: npx prisma migrate dev
--
-- Tablo ve kolon adları Prisma'nın varsayılanıdır (CamelCase, tırnaklı).

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- 1) ÇİFT RANDEVU ENGELİ ------------------------------------------------------
-- Aynı çalışanda, iptal ve gelmedi dışındaki randevuların zaman aralıkları çakışamaz.
-- '[)' yarı-açık: 10:00–10:30 ile 10:30–11:00 çakışmaz. Uygulama hatası, yarış durumu ya da
-- elle yazılmış INSERT olsa bile veritabanı reddeder (SQLSTATE 23P01).
ALTER TABLE "Appointment"
  ADD CONSTRAINT appointment_no_overlap
  EXCLUDE USING gist (
    "staffId" WITH =,
    tstzrange("startsAt", "endsAt", '[)') WITH &&
  ) WHERE ("status" NOT IN ('CANCELED', 'NO_SHOW'));

-- 2) BİR ÇALIŞANDA AYNI ANDA TEK "İŞLEMDE" RANDEVU ------------------------------
-- Canlı ekranda iki tablet aynı anda "İşleme Al"a basarsa ikincisi reddedilir (SQLSTATE 23505).
CREATE UNIQUE INDEX appointment_one_in_progress_per_staff
  ON "Appointment" ("staffId")
  WHERE "status" = 'IN_PROGRESS';

-- 3) ZAMAN ARALIĞI KONTROLLERİ -------------------------------------------------
ALTER TABLE "Appointment"     ADD CONSTRAINT appointment_time_order CHECK ("endsAt" > "startsAt");
ALTER TABLE "TimeBlock"       ADD CONSTRAINT time_block_time_order  CHECK ("endsAt" > "startsAt");
ALTER TABLE "WorkingDay"      ADD CONSTRAINT working_day_weekday    CHECK ("weekday" BETWEEN 1 AND 7);
-- Kapanış gece yarısını aşabilir: en geç ertesi sabah 06:00 (1800); açılış o günün içinde
ALTER TABLE "WorkingInterval" ADD CONSTRAINT working_interval_range CHECK ("startMin" >= 0 AND "startMin" < 1440 AND "endMin" <= 1800 AND "startMin" < "endMin");

-- 4) DÜKKÂN GENELİ HAFTALIK SATIRIN TEKİLLİĞİ -----------------------------------
-- Şemadaki @@unique([shopId, staffId, weekday]) staffId NULL iken NULL'ları birbirinden "farklı"
-- sayar; bu kısmi indeks dükkân geneli (staffId IS NULL) satırları da tekilleştirir.
CREATE UNIQUE INDEX working_day_shop_weekday_uq
  ON "WorkingDay" ("shopId", "weekday")
  WHERE "staffId" IS NULL;

-- 5) AYNI GÜNDE ÇAKIŞAN MESAİ ARALIĞI OLAMAZ -------------------------------------
ALTER TABLE "WorkingInterval"
  ADD CONSTRAINT working_interval_no_overlap
  EXCLUDE USING gist (
    "workingDayId" WITH =,
    int4range("startMin", "endMin", '[)') WITH &&
  );

-- 6) BİLDİRİM İŞÇİSİ YALNIZCA BEKLEYENLERİ TARAR ----------------------------------
CREATE INDEX notification_job_due_idx
  ON "NotificationJob" ("runAt")
  WHERE "status" = 'PENDING';

-- Satır düzeyi güvenlik (RLS) ayrı dosyada: prisma/raw/002_rls.sql
