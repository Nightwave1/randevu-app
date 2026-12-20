# shellcheck shell=bash
# deploy/kur.sh'in ortak işlevleri. Tek başına çalıştırılmaz.

adim()  { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
bilgi() { printf '    %s\n' "$*"; }
uyari() { printf '\033[1;33m    ! %s\033[0m\n' "$*"; }
hata()  { printf '\n\033[1;31mHATA: %s\033[0m\n' "$*" >&2; exit 1; }

# Veritabanına süper kullanıcı (postgres) olarak, parolasız (yerel soket) bağlanır.
# RANDEVU_PSQL yalnızca deneme ortamı içindir (ör. "psql -h 127.0.0.1 -p 5544 -U postgres").
DB_NAME=${RANDEVU_DB:-berber}
psql_su() {
  # shellcheck disable=SC2086 # RANDEVU_PSQL bilerek kelimelere bölünür
  ${RANDEVU_PSQL:-runuser -u postgres -- psql} -X -q -v ON_ERROR_STOP=1 "$@"
}
psql_db() { psql_su -d "$DB_NAME" "$@"; }

# Prisma'nın migration kayıt tablosu (prisma migrate deploy ile aynı biçim).
GOC_TABLOSU='CREATE TABLE IF NOT EXISTS public."_prisma_migrations" (
    "id"                    VARCHAR(36) PRIMARY KEY NOT NULL,
    "checksum"              VARCHAR(64) NOT NULL,
    "finished_at"           TIMESTAMPTZ,
    "migration_name"        VARCHAR(255) NOT NULL,
    "logs"                  TEXT,
    "rolled_back_at"        TIMESTAMPTZ,
    "started_at"            TIMESTAMPTZ NOT NULL DEFAULT now(),
    "applied_steps_count"   INTEGER NOT NULL DEFAULT 0
);'

# prisma/migrations altındaki, henüz uygulanmamış migration'ları sırayla uygular.
# Her biri kendi işleminde (transaction) çalışır ve _prisma_migrations'a yazılır; biri hata verirse
# o migration hiç uygulanmamış olur ve betik durur. Prisma'nın motorunu indirmeye gerek kalmaz,
# kayıt biçimi aynı olduğu için `npx prisma migrate deploy` da sonradan aynı veritabanında çalışır.
goclari_uygula() {
  local kok=$1 d name durum sum n=0
  psql_db -c "SET client_min_messages = warning; $GOC_TABLOSU"
  for d in "$kok"/prisma/migrations/*/; do
    name=$(basename "$d")
    [[ -f "$d/migration.sql" ]] || continue
    [[ $name =~ ^[0-9A-Za-z_]+$ ]] || hata "Beklenmeyen migration adı: $name"
    durum=$(psql_db -Atc "SELECT CASE WHEN rolled_back_at IS NOT NULL THEN 'geri' WHEN finished_at IS NULL THEN 'yarim' ELSE 'tamam' END
                         FROM public.\"_prisma_migrations\" WHERE migration_name = '$name' ORDER BY started_at DESC LIMIT 1")
    case $durum in
      tamam) continue ;;
      yarim) hata "$name migration'ı daha önce yarıda kalmış. Veritabanını kontrol edin." ;;
    esac
    sum=$(sha256sum "$d/migration.sql" | cut -d' ' -f1)
    bilgi "migration: $name"
    {
      echo 'BEGIN;'
      cat "$d/migration.sql"
      echo
      echo "INSERT INTO public.\"_prisma_migrations\" (id, checksum, finished_at, migration_name, started_at, applied_steps_count)
            VALUES (gen_random_uuid()::text, '$sum', now(), '$name', now(), 1);"
      echo 'COMMIT;'
    } | psql_db || hata "$name migration'ı uygulanamadı (yukarıdaki hata). Veritabanı bu migration'dan önceki hâlinde kaldı."
    n=$((n + 1))
  done
  if (( n == 0 )); then bilgi 'veritabanı güncel, yeni migration yok'; else bilgi "$n migration uygulandı"; fi
}

# .env içinde anahtarın değerini okur (yoksa boş).
env_oku() { sed -n "s/^[[:space:]]*$2[[:space:]]*=[[:space:]]*//p" "$1" | tail -1 | sed "s/^'\(.*\)'$/\1/; s/^\"\(.*\)\"$/\1/"; }

# .env'de anahtar yoksa ekler; varsa dokunmaz.
env_ekle() {
  local dosya=$1 anahtar=$2 deger=$3
  if grep -qE "^[[:space:]]*${anahtar}[[:space:]]*=" "$dosya"; then return 0; fi
  [[ -s $dosya && $(tail -c1 "$dosya") != '' ]] && printf '\n' >> "$dosya"
  printf '%s=%s\n' "$anahtar" "$deger" >> "$dosya"
  bilgi ".env: $anahtar eklendi"
}

# .env'de anahtarın değerini değiştirir (yoksa ekler).
env_yaz() {
  local dosya=$1 anahtar=$2 deger=$3 gecici
  if grep -qE "^[[:space:]]*${anahtar}[[:space:]]*=" "$dosya"; then
    gecici=$(mktemp "$dosya.XXXXXX")
    # Değer ortam değişkeniyle geçer: awk -v ters bölüleri yorumlar, komut satırı da başkalarına görünür.
    K=$anahtar V=$deger awk 'BEGIN{k=ENVIRON["K"]; v=ENVIRON["V"]; re="^[ \t]*" k "[ \t]*="} $0 ~ re {print k "=" v; next} {print}' "$dosya" > "$gecici"
    cat "$gecici" > "$dosya" && rm -f "$gecici"
  else
    env_ekle "$dosya" "$anahtar" "$deger"
  fi
}
