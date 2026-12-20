#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Randevu sistemini boş bir Ubuntu sunucusuna kurar ya da kurulu olanı günceller.
# (Oracle Cloud Always Free, Hetzner, Contabo… Ubuntu 22.04 / 24.04, ARM ya da x86)
#
# İlk kurulum (sunucuda, ubuntu kullanıcısıyla):
#   curl -fsSL https://raw.githubusercontent.com/Nightwave1/randevu-app/main/deploy/kur.sh -o kur.sh && sudo bash kur.sh
#
# Güncelleme (GitHub'daki son sürümü çeker, veritabanını günceller, yeniden başlatır):
#   sudo bash /opt/randevu/deploy/kur.sh
#
# Diğer işler:
#   sudo bash /opt/randevu/deploy/kur.sh --alan-adi oleumsrandevu.app   alan adını değiştir (https yeniden alınır)
#   sudo bash /opt/randevu/deploy/kur.sh --sms                          Netgsm SMS bilgilerini gir / değiştir
#   sudo bash /opt/randevu/deploy/kur.sh --yonetici                     Süper Admin hesabı aç ya da şifresini değiştir
#   sudo bash /opt/randevu/deploy/kur.sh --durum                        servislerin durumu ve son kayıtlar
#
# Ne kurar: PostgreSQL, Node.js 22, Caddy (https), uygulama kullanıcısı "randevu", /opt/randevu,
# API ve bildirim işçisi için systemd servisleri, her gece veritabanı yedeği (/var/backups/randevu, 14 gün).
# Şifreler ve gizli anahtarlar sunucuda üretilir, /opt/randevu/.env dosyasında durur (yalnızca randevu okuyabilir).
# Hiçbir şifre ekrana yazılmaz ve hiçbir yere gönderilmez.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

REPO=${RANDEVU_REPO:-https://github.com/Nightwave1/randevu-app.git}
DAL=${RANDEVU_DAL:-main}
KOK=${RANDEVU_KOK:-/opt/randevu}
KULLANICI=randevu
EV=/var/lib/randevu
PORT=3000
YEDEK_DIZINI=/var/backups/randevu
TEST=${RANDEVU_TEST:-}          # yalnızca geliştirici denemesi: sistem paketlerine ve servislere dokunmaz
GIRDI=${RANDEVU_GIRDI:-/dev/tty} # soruların cevabı buradan okunur

# Bu dosya çalışırken git pull ile değişebilir. Bütün kod işlevlerin içinde; en alttaki satır
# "ana; exit" olduğu için bash dosyanın geri kalanını okumaya dönmez.

# ── Küçük yardımcılar (deploy/lib.sh henüz indirilmemiş olabilir) ────────────
_adim() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
_hata() { printf '\n\033[1;31mHATA: %s\033[0m\n' "$*" >&2; exit 1; }

# apt-get: yeni açılan bulut sunucusu ilk dakikalarda kendini güncellerken apt kilitlidir; beklenir ve yeniden denenir.
apt_al() {
  local i
  for i in 1 2 3 4 5 6 7 8 9 10; do
    DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=120 -qq "$@" && return 0
    printf '    apt meşgul ya da hata verdi (sunucu ilk açılışta kendini güncelliyor olabilir); %s/10, 15 sn sonra yeniden...\n' "$i" >&2
    sleep 15
  done
  return 1
}

# Uygulama kullanıcısı olarak çalıştır. İkinci argümandan itibaren komut; -w ile ortam değişkeni aktarılır.
uyg() {
  if [[ -n $TEST ]]; then (cd "$KOK" && "$@"); else (cd "$KOK" && runuser -u "$KULLANICI" -- "$@"); fi
}
uyg_env() { # uyg_env DEG1,DEG2 komut...
  local liste=$1; shift
  if [[ -n $TEST ]]; then (cd "$KOK" && "$@"); else (cd "$KOK" && runuser -u "$KULLANICI" -w "$liste" -- "$@"); fi
}

girdi_ac() { # cevaplar tek bir dosya tanıtıcısından (3) okunur
  [[ -n ${GIRDI_ACIK:-} ]] && return 0
  { [[ -r $GIRDI ]] && exec 3<"$GIRDI"; } 2>/dev/null || _hata "Soru sorulamıyor (terminal yok). Betiği ssh ile bağlıyken çalıştırın: sudo bash kur.sh"
  GIRDI_ACIK=1
}
sor() { # sor DEGISKEN "Soru" [varsayılan]
  local __ad=$1 __soru=$2 __vars=${3:-} __cevap
  girdi_ac
  if [[ -n $__vars ]]; then printf '    %s [%s]: ' "$__soru" "$__vars"; else printf '    %s: ' "$__soru"; fi
  IFS= read -r __cevap <&3 || __cevap=''
  if [[ $GIRDI != /dev/tty ]]; then echo; fi
  printf -v "$__ad" '%s' "${__cevap:-$__vars}"
}
sor_gizli() { # sor_gizli DEGISKEN "Soru"  (yazılanlar ekranda görünmez)
  local __ad=$1 __soru=$2 __cevap
  girdi_ac
  printf '    %s: ' "$__soru"
  if [[ $GIRDI == /dev/tty ]]; then IFS= read -rs __cevap <&3 || __cevap=''; else IFS= read -r __cevap <&3 || __cevap=''; fi
  echo
  printf -v "$__ad" '%s' "$__cevap"
}
evet_mi() { # evet_mi "Soru" e|h(varsayılan)
  local c; sor c "$1 (e/h)" "${2:-h}"
  [[ ${c,,} == e* || ${c,,} == y* ]]
}

# ── 1. aşama: kodu getir, sonra güncel betikle devam et ──────────────────────
kodu_getir() {
  [[ -n $TEST || $EUID -eq 0 ]] || _hata 'Betiği sudo ile çalıştırın:  sudo bash kur.sh'
  if [[ -z $TEST ]]; then
    grep -qi ubuntu /etc/os-release 2>/dev/null || _hata 'Bu betik Ubuntu için yazıldı (22.04 ya da 24.04).'
    if ! command -v git >/dev/null || ! command -v curl >/dev/null; then
      _adim 'git ve curl kuruluyor'
      apt_al update && apt_al install -y git curl ca-certificates >/dev/null
    fi
    if ! id "$KULLANICI" >/dev/null 2>&1; then
      _adim "Uygulama kullanıcısı açılıyor: $KULLANICI"
      useradd --system --home-dir "$EV" --create-home --shell /usr/sbin/nologin "$KULLANICI"
    fi
    install -d -o "$KULLANICI" -g "$KULLANICI" -m 755 "$KOK"
  else
    mkdir -p "$KOK"
  fi

  if [[ ! -d $KOK/.git ]]; then
    _adim "Kod indiriliyor: $REPO"
    [[ -z $(ls -A "$KOK") ]] || _hata "$KOK boş değil ama git deposu da değil. İçini kontrol edin."
    uyg git clone --quiet --branch "$DAL" "$REPO" "$KOK"
  else
    _adim "Son sürüm GitHub'dan çekiliyor"
    if [[ -n $(uyg git status --porcelain --untracked-files=no) ]]; then
      _hata "$KOK içinde elle değiştirilmiş dosyalar var (git status). Değişiklikleri geri alın: cd $KOK && sudo -u $KULLANICI git checkout -- ."
    fi
    uyg git fetch --quiet origin "$DAL"
    local once sonra
    once=$(uyg git rev-parse --short HEAD)
    uyg git merge --quiet --ff-only "origin/$DAL" || _hata "GitHub'daki sürüm yerel kopyayla birleşemedi. cd $KOK && sudo -u $KULLANICI git status"
    sonra=$(uyg git rev-parse --short HEAD)
    if [[ $once == "$sonra" ]]; then printf '    zaten son sürüm (%s)\n' "$sonra"; else printf '    %s → %s\n' "$once" "$sonra"; fi
  fi
}

# ── 2. aşama (indirilen güncel betik) ───────────────────────────────────────

# Sistem paketleri: PostgreSQL, Node.js 22, Caddy
paketler() {
  [[ -n $TEST ]] && return 0
  adim 'Sistem paketleri'
  export DEBIAN_FRONTEND=noninteractive
  apt_al update
  apt_al install -y postgresql cron openssl gnupg debian-keyring debian-archive-keyring apt-transport-https >/dev/null
  bilgi "PostgreSQL $(runuser -u postgres -- psql -XAtc 'show server_version' | cut -d' ' -f1)"

  local nodever
  nodever=$(node -v 2>/dev/null | sed 's/^v//; s/\..*//' || true)
  if [[ -z $nodever || $nodever -lt 22 ]]; then
    bilgi 'Node.js 22 kuruluyor (NodeSource)'
    curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource_setup.sh
    bash /tmp/nodesource_setup.sh >/dev/null
    apt_al install -y nodejs >/dev/null
  fi
  bilgi "Node.js $(node -v)"

  if ! command -v caddy >/dev/null; then
    bilgi 'Caddy kuruluyor'
    if curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --batch --yes --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg \
      && curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' -o /etc/apt/sources.list.d/caddy-stable.list; then
      chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
      apt_al update
    else
      uyari 'Caddy deposuna ulaşılamadı; Ubuntu deposundaki sürüm kurulacak'
      rm -f /etc/apt/sources.list.d/caddy-stable.list
    fi
    apt_al install -y caddy >/dev/null
  fi
  bilgi "Caddy $(caddy version | cut -d' ' -f1)"
}

# Belleği 2 GB'tan az sunucularda (ör. Oracle'ın AMD micro'su) derleme sırasında bellek yetmeyebilir.
takas() {
  [[ -n $TEST ]] && return 0
  local mb
  mb=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
  if (( mb < 2000 )) && [[ -z $(swapon --show --noheadings 2>/dev/null || true) ]]; then
    adim "Bellek ${mb} MB: 2 GB takas alanı açılıyor (/swapfile)"
    fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
    grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  fi
}

genel_ip() {
  [[ -n ${RANDEVU_IP:-} ]] && { echo "$RANDEVU_IP"; return; }
  curl -4 -fsS --max-time 6 https://api.ipify.org 2>/dev/null || curl -4 -fsS --max-time 6 https://ifconfig.me 2>/dev/null || true
}

alan_adi_sor() { # sonucu ALAN değişkenine yazar
  local ip; ip=$(genel_ip)
  bilgi 'Sitenin açılacağı alan adı. Alan adının DNS kaydı (A) bu sunucunun IP adresini göstermeli.'
  if [[ -n $ip ]]; then
    bilgi "Henüz alan adın yoksa boş bırak: deneme için ücretsiz ${ip//./-}.nip.io kullanılır (sonra değiştirilebilir)."
  fi
  while :; do
    sor ALAN 'Alan adı'
    ALAN=${ALAN,,}; ALAN=${ALAN#https://}; ALAN=${ALAN#http://}; ALAN=${ALAN%%/*}
    if [[ -z $ALAN ]]; then
      [[ -n $ip ]] || { uyari 'Sunucunun IP adresi bulunamadı; alan adını yazın.'; continue; }
      ALAN="${ip//./-}.nip.io"
    fi
    [[ $ALAN =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] && break
    uyari "Geçersiz alan adı: $ALAN"
  done
  bilgi "alan adı: $ALAN"
  dns_kontrol "$ip"
}

dns_kontrol() { # alan adı bu sunucuyu gösteriyor mu? (göstermiyorsa yalnızca uyarır)
  local ip=${1:-} cozulen
  [[ -n $ip ]] || ip=$(genel_ip)
  [[ -n $ip && $ALAN != *.nip.io ]] || return 0
  cozulen=$(getent ahostsv4 "$ALAN" 2>/dev/null | awk 'NR==1 {print $1}' || true)
  if [[ $cozulen != "$ip" ]]; then
    if [[ -z $cozulen ]]; then uyari "$ALAN henüz hiçbir sunucuya yönlendirilmemiş (bu sunucu: $ip)."
    else uyari "$ALAN şu an başka bir sunucuyu gösteriyor: $cozulen (bu sunucu: $ip)."; fi
    uyari "Alan adının panelinden bir A kaydı ekle: $ALAN → $ip."
    uyari 'Kayıt yayılınca (birkaç dakika - birkaç saat) https sertifikası kendiliğinden alınır.'
  fi
}

sms_sor() { # .env'ye Netgsm bilgilerini yazar
  local dosya=$1 kod sifre baslik
  bilgi 'Netgsm: API alt kullanıcısının kodu ve şifresi, onaylı gönderici başlığı (Netgsm paneli → API).'
  sor kod 'Netgsm kullanıcı kodu (boş: SMS kapalı)'
  if [[ -z $kod ]]; then
    env_yaz "$dosya" SMS_PROVIDER none
    bilgi 'SMS kapalı: hatırlatmalar yalnızca ücretsiz bildirimle (Web Push) gider.'
    return
  fi
  while :; do
    sor_gizli sifre 'Netgsm şifresi (yazarken görünmez)'
    [[ -n $sifre && $sifre != *"'"* ]] && break
    uyari "Şifre boş olamaz ve ' karakteri içeremez."
  done
  sor baslik 'Gönderici başlığı (ör. OLEUMS)'
  env_yaz "$dosya" SMS_PROVIDER netgsm
  env_yaz "$dosya" NETGSM_USERCODE "$kod"
  env_yaz "$dosya" NETGSM_PASSWORD "'$sifre'"
  env_yaz "$dosya" NETGSM_HEADER "$baslik"
  bilgi 'Netgsm bilgileri .env dosyasına yazıldı.'
}

yonetici_sor() { # YON_EPOSTA ve YON_SIFRE
  while :; do
    sor YON_EPOSTA 'Süper Admin e-postası (giriş adın olacak)'
    YON_EPOSTA=${YON_EPOSTA,,}
    [[ $YON_EPOSTA =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] && break
    uyari 'Geçerli bir e-posta yazın.'
  done
  local tekrar
  while :; do
    sor_gizli YON_SIFRE 'Süper Admin şifresi (en az 10 karakter, yazarken görünmez)'
    (( ${#YON_SIFRE} >= 10 )) || { uyari 'En az 10 karakter olmalı.'; continue; }
    sor_gizli tekrar 'Şifre tekrar'
    [[ $YON_SIFRE == "$tekrar" ]] && break
    uyari 'Şifreler aynı değil.'
  done
}

yonetici_ac() {
  export ADMIN_EMAIL=$YON_EPOSTA ADMIN_PASSWORD=$YON_SIFRE ADMIN_NAME='Yönetici'
  uyg_env ADMIN_EMAIL,ADMIN_PASSWORD,ADMIN_NAME npm run --silent admin
  unset ADMIN_PASSWORD YON_SIFRE
}

# PostgreSQL: veritabanı, roller, şema
veritabani() {
  adim 'Veritabanı'
  local env=$KOK/.env var
  var=$(psql_su -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname = '$DB_NAME'")
  if [[ $var != 1 ]]; then
    bilgi "$DB_NAME oluşturuluyor"
    psql_su -d postgres -c "CREATE DATABASE $DB_NAME ENCODING 'UTF8' TEMPLATE template0" \
                        -c "ALTER DATABASE $DB_NAME SET timezone TO 'UTC'"
    psql_db -f "$KOK/deploy/sema.sql" >/dev/null
    bilgi "şema yüklendi ($(sed -n 's/^-- Kapsadığı son migration: //p' "$KOK/deploy/sema.sql") dahil)"
  fi
  # Roller (berber_app: RLS'e tabi API, berber_system: işçi ve Süper Admin). Şifreler .env'den.
  local app sys pg
  app=$(env_oku "$env" APP_DATABASE_URL | sed -n 's|^postgresql://berber_app:\([^@]*\)@.*|\1|p')
  sys=$(env_oku "$env" SYSTEM_DATABASE_URL | sed -n 's|^postgresql://berber_system:\([^@]*\)@.*|\1|p')
  pg=$(env_oku "$env" DATABASE_URL | sed -n 's|^postgresql://postgres:\([^@]*\)@.*|\1|p')
  [[ -n $app && -n $sys && -n $pg ]] || hata '.env içindeki veritabanı adresleri okunamadı.'
  psql_db -v app_password="$app" -v system_password="$sys" -f "$KOK/prisma/raw/roles.sql" >/dev/null
  # Şifreleri .env ile eşitle (rol önceden başka şifreyle açılmış olabilir). psql değişkeni olarak geçer, komut satırında görünmez.
  psql_db -v a="$app" -v s="$sys" -v p="$pg" >/dev/null <<'SQL'
SELECT format('ALTER ROLE berber_app PASSWORD %L', :'a') \gexec
SELECT format('ALTER ROLE berber_system PASSWORD %L', :'s') \gexec
SELECT format('ALTER ROLE postgres PASSWORD %L', :'p') \gexec
SQL
  goclari_uygula "$KOK"
}

# .env: ilk kurulumda sorular sorulur, sonra hep korunur
env_hazirla() {
  local env=$KOK/.env
  if [[ -f $env ]]; then
    adim 'Ayarlar (.env) korunuyor'
    ALAN=$(env_oku "$env" PUBLIC_URL); ALAN=${ALAN#https://}; ALAN=${ALAN%%/*}
    bilgi "alan adı: $ALAN"
    env_ekle "$env" TRUST_PROXY loopback
    return
  fi
  adim 'İlk kurulum soruları'
  alan_adi_sor
  echo
  yonetici_sor
  echo

  local rnd_app rnd_sys rnd_pg jwt host=${RANDEVU_DB_HOST:-127.0.0.1} port=${RANDEVU_DB_PORT:-5432}
  rnd_app=$(openssl rand -hex 24); rnd_sys=$(openssl rand -hex 24); rnd_pg=$(openssl rand -hex 24)
  jwt=$(openssl rand -base64 48 | tr -d '\n')
  ( umask 077
    cat > "$env" <<EOF
# Sunucu ayarları: deploy/kur.sh üretti. Şifreler bu sunucuda rastgele üretildi; kimseyle paylaşmayın.
# Değiştirdikten sonra:  sudo systemctl restart randevu-api randevu-isci

# Veritabanı (yalnızca bu sunucudan erişilir)
DATABASE_URL=postgresql://postgres:$rnd_pg@$host:$port/$DB_NAME
APP_DATABASE_URL=postgresql://berber_app:$rnd_app@$host:$port/$DB_NAME
SYSTEM_DATABASE_URL=postgresql://berber_system:$rnd_sys@$host:$port/$DB_NAME

# Oturum belirteçlerinin gizli anahtarı. Değişirse herkesin oturumu kapanır.
JWT_SECRET=$jwt
PORT=$PORT
# API, Caddy'nin arkasında: istemcinin gerçek adresi X-Forwarded-For'dan okunur (giriş hız sınırları için)
TRUST_PROXY=loopback

# Sitenin adresi: mesajlardaki bağlantılar, QR kodları
PUBLIC_URL=https://$ALAN
WEB_ORIGIN=https://$ALAN

# SMS: none (kapalı) | netgsm. Değiştirmek için: sudo bash $KOK/deploy/kur.sh --sms
SMS_PROVIDER=none
NETGSM_USERCODE=
NETGSM_PASSWORD=
NETGSM_HEADER=

# WhatsApp Cloud API (README → WhatsApp): none | cloud
WHATSAPP_PROVIDER=none
WHATSAPP_TOKEN=
WHATSAPP_PHONE_NUMBER_ID=

# Ücretsiz bildirim (Web Push). Anahtarlar bir kez üretilir. DEĞİŞTİRME: değişirse müşterilerin açtığı bildirimler geçersiz olur.
VAPID_SUBJECT=mailto:$YON_EPOSTA
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
EOF
  )
  [[ -z $TEST ]] && chown "$KULLANICI:$KULLANICI" "$env"
  chmod 600 "$env"
  bilgi '.env oluşturuldu (şifreler rastgele üretildi)'
  echo
  if evet_mi 'Netgsm SMS bilgilerini şimdi girmek ister misin? (sonra da girilebilir)' h; then sms_sor "$env"; fi
  YENI_KURULUM=1
}

uygulama() {
  adim 'Paketler ve derleme'
  bilgi 'npm ci (birkaç dakika sürebilir)'
  uyg npm ci --no-audit --no-fund --loglevel=error
  uyg npm --prefix web ci --no-audit --no-fund --loglevel=error
  uyg npx prisma generate >/dev/null
  # Bildirim anahtarları yoksa üret (varsa dokunmaz)
  uyg npm run --silent vapid -- --env
  # Sayfalar: yeni sürüm ayrı klasöre derlenir, sonra bir anda yer değiştirir (derleme sırasında site boş kalmaz)
  bilgi 'sayfalar derleniyor'
  rm -rf "$KOK/web/dist-yeni"
  uyg npm --prefix web run --silent build -- --outDir dist-yeni --emptyOutDir --logLevel warn
  [[ -f $KOK/web/dist-yeni/index.html ]] || hata 'Sayfa derlemesi index.html üretmedi.'
  rm -rf "$KOK/web/dist-eski"
  [[ -d $KOK/web/dist ]] && mv "$KOK/web/dist" "$KOK/web/dist-eski"
  mv "$KOK/web/dist-yeni" "$KOK/web/dist"
  rm -rf "$KOK/web/dist-eski"
}

servisler() {
  [[ -n $TEST ]] && return 0
  adim 'Servisler (API, bildirim işçisi)'
  local ad betik aciklama
  for ad in api isci; do
    if [[ $ad == api ]]; then betik=src/api/server.ts; aciklama='Randevu API'; else betik=src/notify/main.ts; aciklama='Randevu bildirim işçisi (SMS, WhatsApp, Web Push)'; fi
    cat > "/etc/systemd/system/randevu-$ad.service" <<EOF
# deploy/kur.sh üretti
[Unit]
Description=$aciklama
After=network-online.target postgresql.service
Wants=network-online.target
StartLimitIntervalSec=0

[Service]
Type=simple
User=$KULLANICI
Group=$KULLANICI
WorkingDirectory=$KOK
ExecStart=$KOK/node_modules/.bin/tsx $betik
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true

[Install]
WantedBy=multi-user.target
EOF
  done
  systemctl daemon-reload
  systemctl enable --quiet randevu-api randevu-isci
  systemctl restart randevu-api randevu-isci
  bilgi 'randevu-api ve randevu-isci çalışıyor (açılışta kendiliğinden başlar)'
}

caddy_ayarla() {
  local hedef=${RANDEVU_CADDYFILE:-/etc/caddy/Caddyfile} yeni
  adim "https (Caddy): $ALAN"
  yeni=$(sed -e "s|{{ALAN}}|$ALAN|g" -e "s|{{KOK}}|$KOK|g" -e "s|{{PORT}}|$PORT|g" "$KOK/deploy/Caddyfile.sablon")
  if [[ -f $hedef ]] && ! grep -q 'deploy/kur.sh bu şablondan' "$hedef"; then
    cp "$hedef" "$hedef.yedek"; bilgi "eski Caddyfile saklandı: $hedef.yedek"
  fi
  printf '%s\n' "$yeni" > "$hedef"
  caddy validate --config "$hedef" --adapter caddyfile >/dev/null 2>&1 || { caddy validate --config "$hedef" --adapter caddyfile; hata 'Caddyfile geçersiz.'; }
  [[ -n $TEST ]] && return 0
  systemctl enable --quiet caddy
  systemctl reload caddy 2>/dev/null || systemctl restart caddy
}

# Oracle'ın Ubuntu imajında iptables 80/443'ü reddeder; ufw açıksa o da engeller.
guvenlik_duvari() {
  [[ -n $TEST ]] && return 0
  local gerekli=() p
  local ufw_durum=''
  command -v ufw >/dev/null && ufw_durum=$(ufw status 2>/dev/null || true)
  if [[ $ufw_durum == *'Status: active'* ]]; then
    for p in 80 443; do grep -qE "^$p(/tcp)? +ALLOW" <<<"$ufw_durum" || gerekli+=("$p"); done
    (( ${#gerekli[@]} )) || return 0
    adim "Güvenlik duvarı (ufw): ${gerekli[*]} kapalı"
    if evet_mi "Site için ${gerekli[*]} numaralı port(lar) açılsın mı?" e; then
      for p in "${gerekli[@]}"; do ufw allow "$p/tcp" >/dev/null; done; bilgi 'açıldı'
    else uyari 'Açılmadı: site dışarıdan açılmaz.'; fi
    return 0
  fi
  command -v iptables >/dev/null || return 0
  local red; red=$(iptables -L INPUT --line-numbers -n 2>/dev/null | awk '$2=="REJECT" || $2=="DROP" {print $1}' | head -1 || true)
  [[ -n $red ]] || return 0
  for p in 80 443; do iptables -C INPUT -p tcp -m state --state NEW --dport "$p" -j ACCEPT 2>/dev/null || gerekli+=("$p"); done
  (( ${#gerekli[@]} )) || return 0
  adim "Güvenlik duvarı (iptables): ${gerekli[*]} kapalı"
  if evet_mi "Site için ${gerekli[*]} numaralı port(lar) açılsın mı?" e; then
    for p in "${gerekli[@]}"; do iptables -I INPUT "$red" -p tcp -m state --state NEW --dport "$p" -j ACCEPT; done
    if command -v netfilter-persistent >/dev/null; then netfilter-persistent save >/dev/null 2>&1 && bilgi 'açıldı ve kaydedildi'
    else uyari 'açıldı ama yeniden başlatınca kaybolabilir (netfilter-persistent yok)'; fi
  else uyari 'Açılmadı: site dışarıdan açılmaz.'; fi
}

yedek() {
  [[ -n $TEST ]] && return 0
  install -d -o postgres -g postgres -m 700 "$YEDEK_DIZINI"
  cat > /etc/cron.d/randevu-yedek <<EOF
# deploy/kur.sh üretti: her gece 03:30 (sunucu saati) veritabanı yedeği, 14 günden eskiler silinir.
# Geri yükleme: sudo -u postgres pg_restore --clean --if-exists -d $DB_NAME $YEDEK_DIZINI/<dosya>.dump
30 3 * * * postgres pg_dump -Fc $DB_NAME > $YEDEK_DIZINI/$DB_NAME-\$(date +\\%F).dump && find $YEDEK_DIZINI -name '*.dump' -mtime +14 -delete
EOF
  chmod 644 /etc/cron.d/randevu-yedek
}

saglik() {
  [[ -n $TEST ]] && return 0
  adim 'Kontrol'

  for _ in $(seq 1 30); do curl -fsS --max-time 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 && break; sleep 1; done
  if ! curl -fsS --max-time 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
    journalctl -u randevu-api -n 30 --no-pager || true
    hata "API açılmadı. Yukarıdaki kayıtları Claude'a gönder."
  fi
  bilgi 'API çalışıyor'
  if systemctl is-active --quiet randevu-isci; then bilgi 'bildirim işçisi çalışıyor'; else uyari 'bildirim işçisi çalışmıyor: sudo journalctl -u randevu-isci -n 50'; fi
  bilgi "https://$ALAN deneniyor (sertifika ilk seferde 1 dakika kadar sürebilir)"
  for _ in $(seq 1 24); do curl -fsS --max-time 5 "https://$ALAN/health" >/dev/null 2>&1 && { HTTPS_TAMAM=1; break; }; sleep 5; done
  if [[ -n ${HTTPS_TAMAM:-} ]]; then bilgi "https://$ALAN açık"; else
    uyari "https://$ALAN henüz açılmadı. Olası sebepler:"
    uyari " - Oracle: Security List'te 80 ve 443 için Ingress kuralı yok"
    uyari ' - alan adının A kaydı bu sunucuyu göstermiyor ya da henüz yayılmadı'
    uyari " Durum: sudo journalctl -u caddy -n 30   (kayıt düzelince kendiliğinden açılır)"
  fi
}

ozet() {
  printf '\n\033[1;32m✔ Hazır.\033[0m\n'
  cat <<EOF

    Süper Admin:      https://$ALAN/admin     (ilk girişte telefonla doğrulama QR kodu çıkar)
    Berber paneli:    https://$ALAN/panel
    Salon TV / tablet: https://$ALAN/ekran
    Dükkân sayfaları:  https://$ALAN/<dükkân-adı>

    Güncellemek için:  sudo bash $KOK/deploy/kur.sh
    Durum ve kayıtlar: sudo bash $KOK/deploy/kur.sh --durum
    Yedekler:          $YEDEK_DIZINI (her gece, 14 gün)
EOF
}

durum() {
  systemctl --no-pager --lines=0 status randevu-api randevu-isci caddy postgresql || true
  echo; journalctl -u randevu-api -u randevu-isci -n 20 --no-pager || true
  echo; ls -lh "$YEDEK_DIZINI" 2>/dev/null | tail -5 || true
}

yeniden_baslat() { [[ -n $TEST ]] || systemctl restart randevu-api randevu-isci; }

ic() {
  # shellcheck source=deploy/lib.sh
  source "$KOK/deploy/lib.sh"
  local env=$KOK/.env
  case ${1:-} in
    --durum) durum; return ;;
    --sms)
      [[ -f $env ]] || hata 'Önce kurulumu yapın: sudo bash kur.sh'
      adim 'SMS (Netgsm)'; sms_sor "$env"; yeniden_baslat; bilgi 'servisler yeniden başlatıldı'; return ;;
    --yonetici)
      [[ -f $env ]] || hata 'Önce kurulumu yapın: sudo bash kur.sh'
      adim 'Süper Admin hesabı'; yonetici_sor; yonetici_ac; return ;;
    --alan-adi)
      [[ -f $env ]] || hata 'Önce kurulumu yapın: sudo bash kur.sh'
      ALAN=${2:-}; [[ -n $ALAN ]] || alan_adi_sor
      ALAN=${ALAN,,}; ALAN=${ALAN#https://}; ALAN=${ALAN%%/*}
      [[ $ALAN =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] || hata "Geçersiz alan adı: $ALAN"
      [[ -n ${2:-} ]] && dns_kontrol
      env_yaz "$env" PUBLIC_URL "https://$ALAN"; env_yaz "$env" WEB_ORIGIN "https://$ALAN"
      uyari 'Eski adresle basılmış QR kodları ve müşterilerin açtığı bildirimler yeni adreste çalışmaz.'
      caddy_ayarla; yeniden_baslat; saglik; ozet; return ;;
  esac
  paketler
  takas
  env_hazirla
  # Önce derle (eski sürüm bu sırada çalışmaya devam eder), sonra veritabanını güncelle, hemen ardından yeniden başlat.
  uygulama
  veritabani
  if [[ -n ${YENI_KURULUM:-} ]]; then
    adim 'Süper Admin hesabı'
    yonetici_ac
  fi
  servisler
  caddy_ayarla
  guvenlik_duvari
  yedek
  saglik
  ozet
}

ana() {
  cd / # postgres kullanıcısının giremediği bir klasörde (ör. /root) çalıştırılırsa psql uyarı vermesin
  if [[ ${1:-} == --ic ]]; then shift; ic "$@"; return; fi
  # Ayar komutları kodu güncellemez (güncelleme derleme ve veritabanı adımıyla birlikte yapılmalı)
  case ${1:-} in
    --durum|--sms|--yonetici|--alan-adi)
      [[ -f $KOK/deploy/lib.sh ]] || _hata 'Önce kurulumu yapın: sudo bash kur.sh'
      [[ -n $TEST || $EUID -eq 0 ]] || _hata 'sudo ile çalıştırın.'
      ic "$@"; return ;;
    -h|--help|--yardim) sed -n '2,22p' "${BASH_SOURCE[0]}"; return ;;
    '') ;;
    *) _hata "Bilinmeyen seçenek: $1  (--alan-adi, --sms, --yonetici, --durum)" ;;
  esac
  kodu_getir
  # İndirilen güncel betikle devam et (bu dosya eski olabilir)
  exec bash "$KOK/deploy/kur.sh" --ic "$@"
}

ana "$@"; exit
