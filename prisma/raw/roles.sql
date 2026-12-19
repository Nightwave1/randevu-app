-- Veritabanı rolleri ve yetkileri. Migration DEĞİLDİR: roller sunucu genelindedir, bir kez elle çalıştırılır.
-- Her veritabanında (berber, berber_test) ayrı ayrı çalıştırın; CREATE ROLE ikinci seferde atlanır,
-- GRANT'ler o veritabanına uygulanır. Tabloların sahibi migration'ları çalıştıran kullanıcıdır (postgres).
--
--   psql -U postgres -h localhost -d berber      -v app_password=UYGULAMA_SIFRESI -v system_password=SISTEM_SIFRESI -f prisma/raw/roles.sql
--   psql -U postgres -h localhost -d berber_test -v app_password=UYGULAMA_SIFRESI -v system_password=SISTEM_SIFRESI -f prisma/raw/roles.sql
--
-- berber_app    : uygulamanın (API) kullandığı rol. RLS'e TABİDİR; her işlemde app.shop_id ayarlanmalıdır.
-- berber_system : arka plan işçisi, Süper Admin ve giriş sırasında kullanıcıyı bulma. RLS'i atlar (BYPASSRLS).

\encoding UTF8
\set ON_ERROR_STOP on

SELECT format('CREATE ROLE berber_app LOGIN PASSWORD %L', :'app_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'berber_app') \gexec

SELECT format('CREATE ROLE berber_system LOGIN BYPASSRLS PASSWORD %L', :'system_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'berber_system') \gexec

-- Rol önceden oluşturulmuşsa da doğru niteliklerde olsun.
ALTER ROLE berber_app NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
ALTER ROLE berber_system NOSUPERUSER BYPASSRLS NOCREATEDB NOCREATEROLE;

SELECT format('GRANT CONNECT ON DATABASE %I TO berber_app, berber_system', current_database()) \gexec
GRANT USAGE ON SCHEMA public TO berber_app, berber_system;

-- Var olan tablolar
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO berber_app, berber_system;
-- Prisma'nın migration kayıt tablosu uygulamaya kapalı
DO $r$ BEGIN
  IF to_regclass('public."_prisma_migrations"') IS NOT NULL THEN
    REVOKE ALL ON TABLE public."_prisma_migrations" FROM berber_app, berber_system;
  END IF;
END $r$;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO berber_app, berber_system;

-- İleride migration'larla eklenecek tablolar da aynı yetkileri alsın
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO berber_app, berber_system;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO berber_app, berber_system;
