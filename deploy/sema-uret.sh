#!/usr/bin/env bash
# Geliştirici aracı: deploy/sema.sql dosyasını, bütün migration'ları uygulanmış bir başvuru veritabanından üretir.
# Boş bir sunucuya kurulumda (deploy/kur.sh) önce bu dosya yüklenir, sonra ondan yeni migration'lar uygulanır.
# Yeni migration eklemek için bu dosyayı yeniden üretmek GEREKMEZ (kurulum yenileri kendisi uygular);
# yalnızca baştan kurulumun daha az adım sürmesi için ara sıra yenilenebilir.
#
#   deploy/sema-uret.sh "postgresql://postgres:SIFRE@localhost:5432/berber"
#
# Başvuru veritabanının prisma/migrations klasöründeki migration'ların HEPSİNİ içermesi gerekir.
set -euo pipefail
cd "$(dirname "$0")/.."
url=${1:?Kullanım: deploy/sema-uret.sh <başvuru veritabanı adresi>}
out=deploy/sema.sql

{
  echo '-- Otomatik üretildi: deploy/sema-uret.sh. Elle düzenlemeyin.'
  echo "-- Kapsadığı son migration: $(basename "$(ls -d prisma/migrations/*/ | sort | tail -1)")"
  echo '\set ON_ERROR_STOP on'
  # \restrict satırları yeni pg_dump'ın güvenlik işaretidir; dosya bizim, eski psql sürümleri tanımasın diye çıkarılır.
  pg_dump --schema-only --no-owner --no-privileges "$url" | grep -v '^\\restrict \|^\\unrestrict '
  echo
  echo '-- Veri: migration''ların eklediği zorunlu satırlar'
  echo 'INSERT INTO public."PlatformSetting" ("id", "phoneVerification") VALUES (1, false) ON CONFLICT DO NOTHING;'
  echo
  echo '-- Prisma''nın migration kaydı: buraya kadar olanlar uygulanmış sayılır (prisma migrate deploy ile uyumlu)'
  cat <<'SQL'
CREATE TABLE IF NOT EXISTS public."_prisma_migrations" (
    "id"                    VARCHAR(36) PRIMARY KEY NOT NULL,
    "checksum"              VARCHAR(64) NOT NULL,
    "finished_at"           TIMESTAMPTZ,
    "migration_name"        VARCHAR(255) NOT NULL,
    "logs"                  TEXT,
    "rolled_back_at"        TIMESTAMPTZ,
    "started_at"            TIMESTAMPTZ NOT NULL DEFAULT now(),
    "applied_steps_count"   INTEGER NOT NULL DEFAULT 0
);
SQL
  for d in $(ls -d prisma/migrations/*/ | sort); do
    name=$(basename "$d")
    sum=$(sha256sum "$d/migration.sql" | cut -d' ' -f1)
    echo "INSERT INTO public.\"_prisma_migrations\" (id, checksum, finished_at, migration_name, started_at, applied_steps_count) VALUES (gen_random_uuid()::text, '$sum', now(), '$name', now(), 1);"
  done
} > "$out"
echo "$out yazıldı ($(wc -l < "$out") satır)"
