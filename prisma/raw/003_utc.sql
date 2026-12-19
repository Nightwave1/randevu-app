-- ─────────────────────────────────────────────────────────────────────────────
-- Veritabanını UTC'ye geçir ve eskiden kaymış saklanan zamanları düzelt.
--
-- Neden: Prisma'nın pg bağdaştırıcısı tarihleri saat dilimi eki olmadan gönderir. Sunucunun saat dilimi
-- UTC değilse (Windows kurulumunda genellikle Europe/Istanbul) PostgreSQL bunları yerel saat sanar ve her
-- an, sunucunun UTC farkı kadar (İstanbul için 3 saat) ERKEN saklanır. Uygulama okurken aynı kaymayı geri
-- aldığı için ekranda her şey doğru görünür; ama veritabanına doğrudan bakan her şey yanlış saati görür.
-- Artık uygulama her bağlantıyı UTC oturumuyla açıyor (src/pg.ts); bu dosya eski kayıtları düzeltir.
--
-- Ne yapar:
--   1. Oturumun saat dilimi UTC değilse, public şemadaki bütün "timestamp with time zone" sütunlarını düzeltir:
--      saklanan anın o saat dilimindeki duvar saati aslında UTC'dir → (değer AT TIME ZONE dilim) AT TIME ZONE 'UTC'.
--      Fark her satır için kendi tarihine göre hesaplanır (yaz saati uygulanan dilimlerde de doğru).
--   2. Veritabanının varsayılan saat dilimini UTC yapar.
-- İkinci kez çalıştırılırsa saat dilimi artık UTC olduğu için hiçbir şeyi değiştirmez.
--
-- Çalıştırma (tablo sahibi kullanıcıyla, ör. postgres):
--   psql -h localhost -U postgres -d berber -f prisma/raw/003_utc.sql
-- ─────────────────────────────────────────────────────────────────────────────
\encoding UTF8
\set ON_ERROR_STOP on

DO $$
DECLARE
  tz   text     := current_setting('TimeZone');
  off  interval := (now() AT TIME ZONE current_setting('TimeZone')) - (now() AT TIME ZONE 'UTC');
  fix  text;
  t    record;
  r    record;
BEGIN
  IF off <> interval '0' THEN
    RAISE NOTICE 'Saat dilimi % (UTC farkı %): kayıtlı zamanlar düzeltiliyor', tz, off;
    fix := '(%1$I AT TIME ZONE %2$L) AT TIME ZONE ''UTC''';

    -- Randevular tek tek: aynı çalışanın randevuları çakışamaz (EXCLUDE kısıtı). Zamanlar ileri kayıyorsa en geçten,
    -- geri kayıyorsa en erkenden başlanır; böylece kayan randevu henüz kaymamış komşusuyla hiç çakışmaz.
    FOR r IN EXECUTE format('SELECT id FROM "Appointment" ORDER BY "startsAt" %s', CASE WHEN off > interval '0' THEN 'DESC' ELSE 'ASC' END) LOOP
      EXECUTE format('UPDATE "Appointment" SET %s WHERE id = $1',
        (SELECT string_agg(format('%1$I = ' || fix, c, tz), ', ')
         FROM unnest(ARRAY['startsAt','endsAt','statusChangedAt','checkedInAt','startedAt','completedAt','canceledAt','createdAt','updatedAt']) AS c))
      USING r.id;
    END LOOP;

    -- Diğer tablolar: her tablonun bütün zaman sütunları tek UPDATE'te (başlangıç < bitiş kuralı bozulmasın)
    FOR t IN
      SELECT c.table_name, string_agg(format('%1$I = ' || fix, c.column_name, tz), ', ') AS cols
      FROM information_schema.columns c
      JOIN information_schema.tables tb ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name AND tb.table_type = 'BASE TABLE'
      WHERE c.table_schema = 'public' AND c.data_type = 'timestamp with time zone'
        AND c.table_name NOT IN ('Appointment', '_prisma_migrations')
      GROUP BY c.table_name
    LOOP
      EXECUTE format('UPDATE %I SET %s', t.table_name, t.cols);
    END LOOP;
  ELSE
    RAISE NOTICE 'Saat dilimi zaten UTC: düzeltilecek kayıt yok';
  END IF;

  EXECUTE format('ALTER DATABASE %I SET timezone TO %L', current_database(), 'UTC');
END $$;
