# Berber randevu sistemi: çekirdek, API, müşteri sayfası, canlı sıra ekranı, berber paneli, SMS / WhatsApp / Web Push bildirimleri ve Süper Admin

Çok kiracılı veritabanı, takvim kapatma algoritması, kiracı yalıtımı (RLS), API, müşterinin telefonda açtığı
randevu sayfası (PWA), dükkândaki tablet ile TV için canlı sıra ekranı, berber panelinde takvim / tatil ayarları,
hizmetler, fiyatlar, çalışanlar ve dükkân ayarları (bağlantı, QR, randevu kuralları, bildirim kanalı),
randevu onayı ile hatırlatmaları SMS / WhatsApp'tan (ve SMS'e ek, ücretsiz Web Push bildirimiyle) gönderen arka plan işçisi ve dükkânları, abonelikleri, ödemeleri
yöneten Süper Admin paneli.

## Çalıştırma

Üç pencere gerekir:

```bash
npm run dev      # 1. pencere, API: http://localhost:3000  (dosya değişince yeniden başlar)
npm run web      # 2. pencere, müşteri sayfası: http://localhost:5173/berber-mehmet
npm run worker   # 3. pencere, bildirim işçisi: onay, hatırlatma ve iptal mesajlarını gönderir
```

Deneme verisi için bir kez `npm run seed` (sıfırlamak için `npm run seed -- --reset`).
Canlı sıra ekranını denemek için bugüne örnek randevular: `npm run seed:sira` (tekrar çalıştırılırsa bugünkü örnekler yeniden kurulur).
Süper Admin ekranı için planlar ve farklı durumlarda 6 örnek dükkân: `npm run seed:dukkanlar`.

Geliştirmede SMS gönderilmez (`SMS_PROVIDER=console`): doğrulama kodu API'nin penceresine, randevu mesajları işçinin
penceresine yazılır (`[SMS → +90…] …`). `WHATSAPP_PROVIDER=console` ile WhatsApp da denenebilir: müşteri WhatsApp'ı
seçerse kod API penceresinde `[WhatsApp → +90…] doğrulama kodu: 123456`, mesajlar işçi penceresinde görünür.

## Müşteri sayfası (web/)

Vite + React + TypeScript, kütüphanesiz küçük yönlendirici. Adresler:

| Adres | Ne |
| --- | --- |
| `/berber-mehmet` | Dükkânın randevu sayfası: hizmet → berber → gün ve saat → ad ve telefon (kod açıksa doğrulama kodu) → onay |
| `/q/K7M2QX` | QR kodu: kısa koddan dükkânın güncel adresine geçer (dükkân adını değiştirse de QR bozulmaz) |
| `/r/<manageToken>` | SMS'teki bağlantı: randevuyu gösterir, iptal ettirir, takvime ekletir |

- Boş saatler 15 saniyede bir, gün şeridi dakikada bir yenilenir; sekmeye dönülünce hemen. Seçili saat başkası tarafından alınır ya da berber kapatırsa müşteri uyarılır. Onay anında dolu çıkarsa (409) saat seçimine geri döner.
- Saatler her zaman dükkânın saat diliminde gösterilir.
- **Müşteri doğrulama kodu** Süper Admin → Sistem'den açılıp kapanır; **varsayılan kapalı**. Kapalıyken müşteri adını,
  telefonunu ve hatırlatmaların nereden geleceğini (WhatsApp / SMS) yazar, "Devam et" der; kod gönderilmez. Onay ve
  hatırlatmalar o numaraya gider. Numara denetlenmediği için: kodsuz bir numara bir dükkânda aynı anda en fazla
  **3 bekleyen randevu** tutar, aynı adresten saatte en fazla **10 kayıt** açılır, kod uç noktaları kapalıdır (kimse
  rastgele numaralara SMS göndertemez), daha önce kodla doğrulanmış müşterinin adı kodsuz istekle değişmez. Kod
  açılınca kodsuz açılmış oturumlar yeniden doğrulama ister (sayfa kendiliğinden kod adımına döner).
- Müşteri bu cihazda 30 gün hatırlanır; alınan randevular hizmet listesinin üstünde "Yaklaşan randevun" olarak görünür.
- Ana ekrana ekleme: dükkâna özel manifest (`/public/shops/:slug/manifest.webmanifest`), service worker (`web/public/sw.js`, API'yi hiç önbelleğe almaz). Tarayıcı kurulum penceresini sunuyorsa (Android Chrome, yalnızca HTTPS) "Ana ekrana ekle" düğmesi; sunmuyorsa Android'de "⋮ menü → Ana ekrana ekle" (Samsung İnternet: "≡ → Sayfayı ekle → Ana ekran"), iPhone'da Safari "Paylaş → Ana Ekrana Ekle" yönergesi. Android Chrome `http://192.168.x.x` gibi ağ adresinde kurulum penceresini, service worker'ı ve bildirimleri hiç açmaz (menüdeki "Ana ekrana ekle" yine çalışır, kısayol olarak); canlıda HTTPS ile tam uygulama olur. Telefonda denemek için Chrome'da `chrome://flags/#unsafely-treat-insecure-origin-as-secure` alanına `http://<bilgisayarın-ip'si>:5173` yazılıp açılabilir.
- **Takvime ekle** (randevu alındı ekranı ve randevu sayfası): Android'de Google Takvim'in "etkinlik ekle" sayfası açılır (Android'deki Google Takvim `.ics` dosyasını açmaz); iPhone'da takvim dosyası sunucudan açılır (`GET /public/appointments/:manageToken/calendar.ics`, `text/calendar`) ve Safari "Takvime Ekle" penceresini gösterir; bilgisayarda "Google Takvim" ya da "Apple / Outlook (.ics)" seçilir. Dosyada başlık, saat, adres, haritadaki yer, randevu bağlantısı ve 1 saat önce hatırlatma var; iptal edilmiş randevu `METHOD:CANCEL` ile gelir.
- Geliştirmede `/public/...` istekleri Vite tarafından API'ye aktarılır (`web/vite.config.ts`). Aynı Wi-Fi'daki telefondan `http://<bilgisayarın-ip'si>:5173/berber-mehmet` ile açılır.
- Canlıda: `npm run web:build` → `web/dist/` sabit dosyalar. Ters vekil (nginx, Caddy) `/public/` isteklerini API'ye, geri kalan her adresi `index.html`'e yönlendirir (SPA).

## Berber paneli (/panel)

Dükkân sahibi ya da çalışan panel e-posta ve şifresiyle girer (oturum 12 saat). Üst menü: **Takvim**, **Hizmetler**,
**Çalışanlar**, **Ayarlar** (adres satırında `?s=hizmetler`, `?s=ayarlar`; geri tuşu çalışır); sağda **Şifre** ve **Çıkış**. Ayarları yalnızca
dükkân sahibi değiştirir; çalışan görüntüler ve sıra ekranında müşteri durumlarını işaretler.

**Geçici şifre.** Süper Admin'in ya da dükkân sahibinin verdiği şifreyle ilk girişte önce kendi şifresini belirler
(en az 8 karakter); o zamana kadar API yalnızca `/panel/me` ve şifre değiştirmeye izin verir (`PASSWORD_CHANGE_REQUIRED`).
Kapatılan hesabın (ayrılan çalışan) açık oturumu da hemen düşer.

**Kurulum uyarısı.** Müşterinin seçebileceği hizmet yoksa (hiç hizmet yok ya da yapan aktif çalışan yok) her ekranın
üstünde uyarı ve "Hizmet ekle" düğmesi çıkar.

### Hizmetler ve fiyatlar

- Ad, süre (5 dakikanın katı; 15/20/30/45/60/90 hazır), fiyat (₺, kuruşlu yazılabilir: `399,90`).
- **Kimler yapar:** "Herkes" (sonradan eklenen çalışanlar da) ya da yalnızca seçilenler.
- Boş dükkânda berberlerin en sık hizmetleri öneri olarak çıkar (fiyatsız; sahibi yazar).
- Müşteri sayfasındaki sıra ↑ ↓ ile değişir. Aynı adlı ikinci hizmet açılmaz.
- Fiyat ya da süre değişikliği yalnızca yeni randevulara uygulanır (randevu açılırken kopyalanır).
- Randevusu olan hizmet silinmez, "Satışta" anahtarıyla kaldırılır; hiç kullanılmamış hizmet silinir.
- Yapan aktif çalışanı olmayan hizmet müşteri sayfasında gösterilmez (seçilip saat bulunamaması olmasın).

### Çalışanlar

- Ad, renk (takvim ve sıra ekranı), yaptığı hizmetler, "Çalışıyor" anahtarı, sıra.
- **Plan sınırı:** aktif çalışan sayısı planın `maxStaff` değerini geçemez (`STAFF_LIMIT`); pasif çalışan sayılmaz.
- Bir çalışandan "Herkes" hizmeti kaldırılınca hizmet diğer aktif çalışanlarla açık listeye döner. Açık listedeki son
  kişi çıkarılamaz (`SERVICE_NEEDS_STAFF`): önce başkasına verilir ya da hizmet satıştan kaldırılır.
- **Pasife alma:** ileri tarihli randevusu varsa liste gösterilir; "İptal et ve müşterilere haber ver" ile randevular
  iptal edilir, müşterilere iptal mesajı sıraya girer. Pasif çalışanın panel girişi de kapanır.
- Geçmiş randevusu olan çalışan silinmez, pasife alınır.
- **Panel girişi:** sahip, çalışana e-postayla giriş açar; geçici şifre bir kez gösterilir. "Yeni geçici şifre" ve
  "Girişi kapat" aynı yerde. Dükkân sahibinin kendi girişi buradan değiştirilmez.
- Çalışanın izin günleri Takvim ekranında onun sekmesinden ayarlanır.

### Dükkân ayarları

Her kart ayrı kaydedilir; değişiklik yokken "Kaydet" kapalıdır, "Geri al" kaydedilmemiş değişikliği bırakır.
Çalışan aynı ekranı salt okunur görür (bağlantıyı ve QR'ı paylaşabilir).

- **Dükkân bilgileri:** ad (müşteri sayfası ve SMS'ler), telefon (cep, sabit hat, 444'lü ya da `+` ile yabancı numara;
  `+90…` olarak saklanır, geçersizse `INVALID_PHONE`), adres. Üst menüdeki dükkân adı hemen değişir.
- **Logo:** "Logo yükle" ile resim seçilir; tarayıcı en çok 512 piksele küçültüp WebP'ye çevirir (desteklemezse PNG,
  büyükse JPEG). Sunucu dosyanın gerçekten PNG / JPEG / WebP olduğunu ilk baytlarından denetler (SVG ve GIF kabul
  edilmez, en çok 512 KB) ve veritabanında saklar (`ShopLogo`; dosya sunucusu gerekmez). Adresi `/public/logos/<id>`,
  her yüklemede değişir (tarayıcı önbelleği eski logoyu göstermez). Logo müşteri sayfasının ve randevu sayfasının
  başında, sıra ekranında (tablet ve TV) ve masa kartında görünür; kırpılmaz, beyaz zeminde sığdırılır.
- **Konum (Google Haritalar):** Google Haritalar paylaşım bağlantısı (`maps.app.goo.gl/…`), uzun bağlantı ya da
  koordinat (`41.0082, 28.9784`) yapıştırılıp "Bul"a basılır; önizleme haritasında işaret doğruysa "Bu konumu kaydet".
  Telefonda "Bulunduğum yeri kullan" da olur (yalnızca https adreste ya da `localhost`'ta). Kısa bağlantıyı sunucu açar:
  yönlendirmeleri en çok 6 adım, yalnızca Google adreslerine izler (çerez onayı sayfası dahil), 6 saniyede vazgeçer,
  kullanıcı başına dakikada 20 deneme. Müşteri sayfasında yalnızca başlığın sağ üstünde konum simgesi çıkar: yol
  tarifini açar (telefonda Google Haritalar uygulaması). Konum yoksa adres varsa adresle aranır. Adres başlıkta yazmaz;
  4. adımda (onay), randevu alındı ekranında ve randevu sayfasında yazar. Google'ın bağlantı biçimleri (Maps URLs)
  API anahtarı istemez; paneldeki önizleme haritası da anahtarsızdır.
- **Müşteri bağlantısı ve QR:** `PUBLIC_URL/<adres>` bağlantısı (Kopyala, Paylaş, Aç). QR kodu kısa kodu gösterir
  (`/q/<kod>`), bu yüzden adres değişse de basılı QR çalışır. QR'ı PNG (1024 px) ya da SVG olarak indir;
  "Masa kartı yazdır" A5 kart basar (dükkân adı, QR, bağlantı, telefon). `PUBLIC_URL` `localhost` ise ekranda
  telefonla denemek için ağ adresini yazma uyarısı çıkar.
- **Adresi değiştir:** yazarken uygunluk denetlenir (ayrılmış ya da başka dükkânın kullandığı adres, öneri).
  Eski adres dükkânda kalır ve yeni adrese yönlenir (301); dükkân eski adresini yeniden seçebilir, başka dükkân alamaz.
- **Randevu kuralları:** en erken (Hemen, 15 dk, 30 dk, 1 / 2 / 3 saat, 1 gün önceden), en geç (1 hafta – 3 ay
  ilerisi), saat aralığı (10 / 15 / 20 / 30 / 60 dk). Altında kuralı anlatan cümle. En erken süre en geç süreden kısa
  olmalı (`INVALID_RULES`). Müşteri sayfası boş saatleri hemen yeniler.
- **Bildirim kanalı:** "Yalnızca SMS" ya da "WhatsApp ve SMS: müşteri seçer" (aşağıda *Müşterinin kanal seçimi*).
  WhatsApp platformda bağlı değilse uyarı çıkar ve müşteriye seçenek gösterilmez. WhatsApp açıkken kaç müşterinin
  WhatsApp'ı, kaçının SMS'i seçtiği yazar. Onay ve 24 saat önce hatırlatma mesajının önizlemesi kaç SMS tutacağıyla
  gösterilir. Gönderilmeyi bekleyen hatırlatmalar da yeni ayara geçer: WhatsApp kapanırsa herkese SMS, açılınca her
  müşteriye kendi seçtiği kanaldan.

### Takvim ve tatil ayarları

- **Hızlı kapat (tek dokunuş):** "Bugün şu andan sonra", "Bugün tüm gün", "Yarın tüm gün". Seçili sekme için uygulanır (Tüm dükkân ya da bir çalışan); 10 saniye içinde "Geri al".
- **Saat aralığı / gün kapat:** pencereden ya da takvimde boş bir yere dokunarak. Gün (Bugün / Yarın / tarih), saatler (15 dakikalık), çok günlük izin (son gün), kim için, neden (Mola, Hastalık, Tatil / izin, Acil durum, Diğer), not.
- **Randevu çakışması:** aralıkta randevu varsa pencere saat, müşteri, hizmet ve berberle listeler: "Randevular kalsın, yeni alımı kapat" ya da "İptal et ve müşterilere haber ver".
- **Haftalık günler:** "Her Pazar kapalı" tek anahtar; kapatınca saatler saklanır. Çalışan sekmesinde aynı anahtar o çalışanın haftalık izin günüdür.
- **Açılış / kapanış saatleri** (yalnızca dükkân sahibi): "Haftalık çalışma günleri" kartında **Saatleri düzenle**. Her gün
  için açık / kapalı, açılış ve kapanış (15 dakikalık adımlarla), **Öğle arası ekle** (günde en fazla 3 aralık), bir günün
  saatlerini **Tüm açık günlere uygula**. Hatalı saat (kapanış açılıştan önce, üst üste binen aralık) kaydedilmez.
  Kaydedince müşteri sayfası yeni saatleri hemen gösterir. Yeni saatlerin dışında kalan ileriki randevu varsa liste
  gösterilir: "Randevular kalsın" ya da "İptal et ve müşterilere haber ver". Çalışanın kendi izin günleri bozulmaz;
  çalışan dükkân saatleri içinde çalışır. İşlem geçmişine `hours.update` olarak yazılır.
- **Gece yarısından sonra kapanış:** kapanış en geç ertesi sabah 06:00 olabilir; seçeneklerde "24:00" yok, gece yarısı
  "00:00 (gece yarısı)", sonrası "00:30 (gece)" diye yazar (`endMin` 1440'ı aşar, en çok 1800). Gece yarısından sonraki
  saatler o güne sayılır ("iş günü", `src/availability.ts`): Cumartesi 09:00–00:30 ise müşteri Cumartesi listesinde
  "Gece yarısından sonra" başlığıyla 00:00'ı görür; panel takviminde, gün listesinde ve sıra ekranında da Cumartesiye
  sayılır. Cumartesi tüm gün kapatılırsa gecesi de kapanır; Pazarın tüm gün kapatılması Cumartesi gecesini kesmez.
  Gece mesaisi ertesi günün açılışına taşamaz (ör. Pazar 00:00'da açılıyorsa); panel bunu kaydetmeden söyler.
- **Yaklaşan kapatmalar** listesi ve takvimdeki kapalı bloğa dokunarak "Geri aç".
- Haftalık ızgara: randevular, kapatmalar, mesai dışı saatler, şu anki saat çizgisi; "Tüm dükkân" sekmesinde her çalışan ayrı şerit. Telefonda tek günlük görünüm.
- **Müşteri ekranına anında yansır:** kapatma `pg_notify` ile duyurulur, müşteri sayfası `GET /public/shops/:slug/stream` akışından haber alıp boş saatleri hemen yeniler (seçtiği saat kapandıysa uyarılır). Panel de dükkândaki her değişikliği (yeni randevu, iptal) anlık görür.
- Saatler her zaman dükkânın saat diliminde; panel kapatmayı "yerel tarih + dakika" olarak gönderir, çeviriyi sunucu yapar.

## Canlı sıra ekranı (/ekran)

Dükkândaki cihazda `http://<adres>/ekran` açılır. İki tür vardır:

| Cihaz | Ne gösterir | Nasıl kurulur |
| --- | --- | --- |
| Tezgâh tableti | Koltuktakiler, sıra, bitenler; tam isim, telefon, berbere not. Tek dokunuş: Geldi, İşleme Al, Tamamla, Gelmedi; 10 saniye içinde Geri Al | Dükkân sahibinin e-posta ve şifresiyle bir kez |
| Salon ekranı (TV) | Koltuktakiler (varsayılan: alt alta) ve sıradakiler; isimler kısaltılır ("Ahmet Y."), telefon ve buton yok; randevu QR kodu. Görünüm Süper Admin → Sıra ekranı'ndan, çözünürlüğe göre | TV'de çıkan 6 haneli kod tablette ⋯ menüsünden girilir (ya da sahip girişiyle) |

- Cihaz belirteci uzun ömürlüdür, yalnızca o cihazda durur; veritabanında özeti tutulur. Tabletteki menüden bağlı ekranlar görülür ve kaldırılır.
- TV'ye müşterinin tam adı ve telefonu hiç gönderilmez (maskeleme sunucuda yapılır).
- Anlık güncelleme: servisler değişikliği `pg_notify('realtime', …)` ile duyurur (yalnızca COMMIT olursa iletilir); API tek bir LISTEN bağlantısıyla dinler (`src/realtime.ts`) ve ekranlara Server-Sent Events ile "değişti" der (`GET /board/stream`); ekran listeyi yeniden çeker. Sunucu 10 saniyede bir ping atar; 25 saniye veri gelmezse ekran yeniden bağlanır. Akış kapalıyken 10 saniyede bir yoklanır.
- Koltuk doluyken sıradakini "İşleme Al": ekran sorar, onaylanırsa önceki tamamlanıp yenisi başlatılır. Aynı anda iki tabletten basılırsa (revizyon) ikinciye "liste yenilendi" denir.
- Ekranın kararmaması için Wake Lock kullanılır (HTTPS ya da localhost gerekir); cihazın ekran zaman aşımını da kapatmak önerilir.

### Boş koltuk, kapıdan gelen müşteri, koltuk ekleme (tezgâh tableti)

- **Boş koltuğa al.** Bir koltuk boşken başka çalışanı bekleyen, gelmiş ("Geldi") bir müşteri varsa boş koltuğun
  kartında "Bekleyen müşteri · Mehmet sırasında" ve **Bu koltuğa al** çıkar. Önce koltuğu dolu olan çalışanı
  bekleyenler önerilir; hizmeti o koltuktaki çalışan vermiyorsa ya da boş koltuğun bir sonraki randevusuna
  yetişmeyecekse önerilmez. Onaylanınca randevu boş koltuktaki çalışana geçer, işlem hemen başlar, bekleyen
  hatırlatmalar durur; eski çalışanın o saati yeni müşteriye açılır.
- **Kapıdan gelen müşteri.** Başlıktaki **+ Müşteri** ya da boş koltuktaki **+ Kapıdan gelen müşteri**: ad (zorunlu),
  telefon (isteğe bağlı), koltuk ve hizmet seçilir. **Hemen başla** koltuk boşsa işlemi başlatır (bir sonraki randevuya
  yetişmiyorsa söyler); **Sıraya ekle** o koltuğun ilk boşluğuna "Geldi" olarak ekler. Telefon yazılırsa müşteri kaydı
  bulunur ya da açılır (geçmişi birikir); yazılmazsa telefonsuz müşteri açılır. Müşteri karşıda olduğu için mesaj
  gönderilmez; telefonsuz müşteriye zaten mesaj gidemez (işçi `NO_PHONE` ile atlar).
- **Koltuk ekle.** Koltuk listesinin altındaki **+ Koltuk ekle** yeni çalışan açar: bütün hizmetleri verir, dükkân
  saatlerinde çalışır ve online randevu da alır; hizmetleri, saatleri ve panel girişi panelden değiştirilir. Paketin
  koltuk sınırı geçerlidir. Çalışanın panel girişiyle açılan tezgâh ekranı koltuk ekleyemez (dükkân sahibi ya da
  sahibin kurduğu tablet ekler).
- Erken biten bir işin ayrılmış saati, o koltuğa kapıdan gelen ya da başka koltuktan gelen müşteri alınırken bırakılır
  (çakışma kısıtı bitmiş randevuyu da sayar).

**Denemek.** `npm run seed:sira` şu anın çevresine örnek randevular kurar (son 3 saatte bitenler, Emre'nin koltuğunda süren
bir işlem, yarım saat içinde gelen biri, sonraki 3 saattekiler; Mehmet'in koltuğu boş), günün hangi saatinde
çalıştırılırsa çalıştırılsın ekran dolu görünür. Windows'ta `sanal-tv.ps1` bilgisayarda ayrı profilli iki pencere açar:
**sanal tablet** ve **sanal TV** (her biri ayrı cihaz sayılır; eşleşme pencerenin profilinde durur, `-Sifirla` ile
unutulur). Gerçek TV'de: bilgisayarla aynı Wi-Fi'da TV'nin tarayıcısında `http://<bilgisayarın-ip'si>:5173/ekran`
(`vite.config.ts`'te `host: true`). Windows ağı "Özel ağ" olmalı; gerekirse 5173 için gelen bağlantı izni verilir.
Eski TV tarayıcıları modern JavaScript'i çalıştıramayabilir; o zaman bilgisayarı HDMI ile bağlayıp (Win+P → Genişlet)
ya da kablosuz yansıtıp (Win+K) sanal TV penceresini tam ekran (F11) açmak yeter. `http://IP` üzerinde Wake Lock
çalışmaz: TV'nin uyku / ekran koruyucu ayarı kapatılmalı.

## Bildirimler: onay ve hatırlatmalar (npm run worker)

Randevu alınınca mesajlar `NotificationJob` tablosuna sıraya girer: hemen bir **onay**, randevudan **24 saat** ve **1 saat**
önce birer **hatırlatma**. Dükkân bir aralığı kapatıp randevuları iptal ederse **iptal bildirimi** eklenir, bekleyen
hatırlatmalar atlanır. `npm run worker` bu sırayı okuyup gönderir.

- **Kanal:** dükkân "Yalnızca SMS" ise SMS; "WhatsApp ve SMS" ise müşterinin seçtiği kanal (`Customer.notifyChannel`),
  müşteri hiç seçmediyse (panelden eklenen, eski müşteri) dükkânın ilk tercihi (`notifyChannels[0]`); `src/channels.ts`.
  Meta'nın gönderirken verdiği kalıcı bir hata olursa (şablon onaysız, numara geçersiz…) SMS denenir; SMS her zaman son
  çaredir.
- **Geçici hata** (ağ, sağlayıcı yoğun): 1, 5, 15, 60 dakika sonra yeniden denenir; 5 denemede olmazsa `FAILED`.
- **Göndermeden önce son kontrol:** randevu iptal edildiyse ya da müşteri zaten geldiyse hatırlatma atlanır (`SKIPPED`).
  24 saat hatırlatması 22:00–08:00 arasına düşerse (dükkânın saatiyle) sabah 08:00'e ertelenir; o saat randevuya 2 saatten
  az kalıyorsa hiç gönderilmez. Randevuya 6 saatten az varken alınan randevuda 24 saat hatırlatması, 1 saatten az varken
  1 saat hatırlatması oluşturulmaz (onay yeter).
- **Hız:** işçi 5 saniyede bir sırayı yoklar; ayrıca `pg_notify` ile duyurulan her değişiklikte hemen uyanır (yeni randevunun
  onayı yarım saniye içinde gider).
- **Birden çok işçi** aynı anda çalışabilir: iş `FOR UPDATE SKIP LOCKED` ile alınır, bir mesaj bir kez gönderilir. İşçi
  gönderirken kapanırsa iş 5 dakika sonra sıraya geri döner; bu durumda mesaj nadiren iki kez gidebilir (en az bir kez teslim).
- **Kısa bağlantı:** mesajdaki `PUBLIC_URL/r/<22 karakter>` randevuyu görme / iptal sayfasıdır (`manageToken`'ın kısa hali);
  API iki biçimi de kabul eder.
- Örnek mesaj: `Berber Mehmet: Hatırlatma, randevun yarın 10:45. Saç kesimi (Mehmet). Gelemeyeceksen iptal et: https://…/r/ZPSmWnhY…`

### SMS: Netgsm

`.env` içinde `SMS_PROVIDER=netgsm`, `NETGSM_USERCODE`, `NETGSM_PASSWORD`, `NETGSM_HEADER`.

- Netgsm panelinden bir **API alt kullanıcısı** açın (ana hesap şifresi yerine); mümkünse sunucunun IP adresiyle sınırlayın.
- Gönderici başlığı (`NETGSM_HEADER`) Netgsm'de **onaylı** olmalıdır.
- Mesajlar bilgilendirme amaçlıdır; İYS filtresi kapalı gönderilir (`iysfilter: 0`). Kampanya / tanıtım mesajı göndermeyin.
- Kullanılan uç nokta `POST https://api.netgsm.com.tr/sms/rest/v2/send` (Basic auth). Hata kodları: 20, 50, 51, 70 kalıcı;
  30, 40, 41, 80, 85, 100 ve 5xx geçici sayılır. Canlıya almadan önce uç noktayı ve kodları Netgsm panelindeki API
  belgesiyle karşılaştırın.

### WhatsApp: Cloud API

`.env` içinde `WHATSAPP_PROVIDER=cloud`, `WHATSAPP_TOKEN` (kalıcı sistem kullanıcısı belirteci), `WHATSAPP_PHONE_NUMBER_ID`.
Dükkânın `notifyChannels` ayarında WhatsApp ilk sırada olmalı.

İşletme mesajları yalnızca **onaylı şablonlarla** başlatılabilir. Meta Business Manager'da üç şablon açın:
kategori **Utility**, dil **Turkish (tr)**, parametre türü **adlandırılmış** (named).

| Şablon adı | Gövde |
| --- | --- |
| `randevu_onay` | `{{dukkan}}: Randevun alındı, {{zaman}}. {{hizmet}} ({{berber}}). Görmek ya da iptal etmek için: {{baglanti}}` |
| `randevu_hatirlatma` | `{{dukkan}}: Hatırlatma, randevun {{zaman}}. {{hizmet}} ({{berber}}). Gelemeyeceksen iptal et: {{baglanti}}` |
| `randevu_iptal` | `{{dukkan}}: {{zaman}} randevun dükkân tarafından iptal edildi, kusura bakma. Yeni randevu için: {{baglanti}}` |

Doğrulama kodu için dördüncü bir şablon açın: kategori **Authentication** (Kimlik doğrulama), dil **Turkish (tr)**,
ad `randevu_kod` (başka ad için `.env`'de `WHATSAPP_CODE_TEMPLATE`), düğme **Kodu kopyala** (copy code), "Güvenliğiniz
için bu kodu kimseyle paylaşmayın" satırı açık, kodun süresi **5 dakika**. Bu şablonun metnini Meta belirler
("123456 doğrulama kodunuzdur."); kod gövdeye ve düğmeye verilir.

Meta'nın gönderim anında verdiği kalıcı hatada (şablon onaysız, numara geçersiz…) mesaj SMS'le gider. **Numarada WhatsApp
yoksa Meta bunu çoğu zaman sonradan bildirir** (durum bildirimi, `131026`); bu sürüm o bildirimi dinlemiyor. Bu yüzden
WhatsApp'ı seçen müşterinin kodu WhatsApp'tan gider: kodu girebildiyse numarasında WhatsApp var demektir. Kod gelmezse
müşteri 15 saniye sonra "SMS ile gönder"e dokunur ve mesajları SMS'ten alır.

**Ücret:** WhatsApp mesajlarını Meta, platformun WhatsApp işletme hesabına mesaj başına ücretlendirir (onay, hatırlatma
ve iptal *utility*, doğrulama kodu *authentication* fiyatından; ülkeye göre değişir). 1 Ekim 2026'dan beri müşteri
yazdıktan sonraki 24 saat içinde gönderilen mesajlar da ücretlidir. WhatsApp mesajları dükkânın SMS hakkına sayılmaz.

### Müşterinin kanal seçimi: WhatsApp ya da SMS

Uygulama (ana ekrana ekleme, bildirim) istemeyen müşteri için: dükkân Ayarlar → Müşteri bildirimleri'nde **"WhatsApp ve
SMS: müşteri seçer"**i açtıysa ve platformda WhatsApp bağlıysa (`WHATSAPP_PROVIDER=console | cloud`):

- **Doğrulama kodu kapalıyken (varsayılan)** ad ve telefonun altında "Hatırlatmalar nereden gelsin?" sorulur: **WhatsApp**
  (seçili gelir) ya da **SMS**. Kod gitmez; onay ve hatırlatmalar seçilen kanaldan o numaraya gider. Numarada WhatsApp
  yoksa Meta bunu sonradan bildirir ve bu sürüm o bildirimi dinlemez: o müşterinin WhatsApp mesajları ulaşmaz.
- **Doğrulama kodu açıkken** soru "Kod ve mesajlar nereden gelsin?" olur. Düğme "Kodu WhatsApp'tan gönder" olur; kod
  WhatsApp'a gelir ve **SMS hakkına sayılmaz**. Aşağıdaki iki madde kod açıkken geçerlidir.
- WhatsApp'a gönderim o anda olmazsa kod aynı istekte SMS'le gider ("Kodu WhatsApp'a gönderemedik, SMS ile gönderdik").
  Kod gelmezse 15 saniye sonra "Kod gelmedi mi? SMS ile gönder". Gönderilen bütün kodlar 5 dakika geçerlidir; geç gelen
  WhatsApp kodu da işe yarar. 10 dakikada 3 kod sınırı iki kanal için ortaktır.
- **Kodun geldiği kanal müşterinin kanalı olur:** WhatsApp'taki kodu giren WhatsApp'tan, SMS kodunu giren SMS'ten alır.
  Onay, 24 saat ve 1 saat önce hatırlatma ve dükkân iptal bilgisi bu kanaldan gider.
- **Onay ekranında** "Mesajlar: WhatsApp'tan · SMS'e geç", **randevu sayfasında** (mesajlardaki bağlantı) aynı satırla
  müşteri kanalını değiştirebilir; o müşterinin bu dükkândaki bekleyen bütün mesajları yeni kanala geçer, gönderilmiş
  olanlara dokunulmaz.
- WhatsApp'ı seçen iPhone kullanıcısına "ana ekrana ekle" kartı gösterilmez; Android'de "Bildirimleri aç" yine
  önerilir (ücretsiz ek).
- Dükkân "Yalnızca SMS"e dönerse seçenek kaybolur ve herkese SMS gider; müşterinin seçimi saklanır, WhatsApp yeniden
  açılınca geçerli olur.

### Ücretsiz bildirim (Web Push)

Müşteri randevu aldıktan sonra (ya da randevum sayfasında) **Bildirimleri aç**'a dokunursa hatırlatmalar o telefona
bildirim olarak da gelir. **SMS'in yerine değil, yanında** gider; bildirim için ücret ödenmez.

- **Kurulum:** `npm run vapid -- --env` sunucunun anahtar çiftini (VAPID) üretip `.env`'ye ekler (`VAPID_PUBLIC_KEY`,
  `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`). Anahtar varsa dokunmaz. **Anahtarlar bir kez üretilir, değiştirilmez:** değişirse
  müşterilerin açtığı bütün bildirimler geçersiz olur. Özel anahtar gizlidir. `VAPID_SUBJECT` canlıda kendi iletişim
  adresiniz olmalı (`mailto:destek@alanadiniz.com`); Apple ve Google sorun olursa buraya yazar. Anahtar yoksa müşteri
  sayfasında düğme görünmez, işçi bildirim işlerini atlar. Geliştirmede bildirimi hemen görmek için
  `npm run dene:bildirim` bekleyen bildirim hatırlatmalarının zamanını şimdiye çeker (SMS'lere dokunmaz);
  `npm run dene:bildirim -- --sms` aynı randevuların 1 saat önceki SMS'ini de çeker (yalnızca deneme kurulumunda).
- **Ne zaman:** 24 saat ve 1 saat önceki hatırlatma, dükkân iptal ederse iptal bilgisi. Onay mesajı bildirimle gitmez
  (müşteri o anda sayfadadır). SMS ile aynı kurallar geçerli: iptal edilen randevuya gitmez, 24 saatlik hatırlatma gece
  22:00–08:00 arasına düşerse sabaha kalır.
- **Kuyruk:** bildirim SMS'in yanında ayrı bir iştir (`NotificationJob`, kanal `WEB_PUSH`). Müşteri açınca bekleyen
  hatırlatmalarının bildirim kopyası açılır; sonraki randevularında hemen açılır. Dükkânın SMS / WhatsApp kanal
  tercihi bildirim işlerine dokunmaz.
- **Bir müşteri, birden çok cihaz:** her cihaza gider (en çok 10). Aynı telefon birden çok dükkâna abone olabilir.
  Push sunucusu "abonelik bitti" derse (404 / 410: uygulama silindi, izin kaldırıldı) cihaz silinir; son cihaz da
  gittiyse bekleyen bildirimler atlanır. 429 ve 5xx'te SMS gibi yeniden denenir; 401 / 403'te (VAPID anahtarı hatalı)
  iş başarısız olur ve işçi penceresine nedeni yazılır.
- **Gizlilik ve güvenlik:** mesaj müşterinin tarayıcı anahtarıyla şifrelenir (RFC 8291); Google, Apple, Mozilla,
  Microsoft içeriği göremez. İşçi yalnızca bu dört firmanın push sunucularına istek atar; başka bir adres
  (iç ağdaki bir sunucu gibi) abonelik olarak kabul edilmez. Tarayıcının tam imzası değil, "Android · Chrome" gibi kısa
  adı saklanır.
- **Bildirim:** başlık dükkânın adı, metin "Randevun yarın 14:30. Saç kesimi (Mehmet). Gelemeyeceksen dokun, iptal et."
  Dokununca randevu sayfası açılır (iptalde dükkânın sayfası). Aynı randevunun 1 saatlik bildirimi 24 saatliğin yerine
  geçer; teslim edilmemiş eski bildirim de yenisiyle değişir.
- **Telefonlar:** Android'de Chrome, Samsung Internet, Firefox, Edge doğrudan çalışır. **iPhone'da iOS 16.4 ve sonrası,
  yalnızca ana ekrana eklenen uygulamada** çalışır: Safari'de kart, "Paylaş → Ana Ekrana Ekle" yönergesini gösterir; ana
  ekrandaki simge o randevunun sayfasını açar, müşteri orada "Bildirimleri aç"a dokunur. iOS 16.4 öncesinde kart görünmez.
- **HTTPS gerekir:** bildirim yalnızca güvenli sayfada çalışır (https ya da bilgisayarda `localhost`). Telefonla
  `http://192.168…` adresinden açılan sayfada düğme görünmez; canlıda site zaten https olmalıdır.
- **Panel:** Ayarlar → Müşteri bildirimleri'nde bildirimi açan müşteri sayısı ve örnek bildirim; Süper Admin → Sistem'de
  bildirim sayıları.
- **SMS masrafını düşürmek (dükkân ayarı):** "Bildirimi açık müşterilere 1 saat önceki hatırlatmayı SMS ile gönderme"
  (`Shop.pushOnlyReminder1h`, varsayılan kapalı). Karar gönderim anında verilir: aynı randevunun bildirimi gönderildiyse
  1 saat önceki SMS (ya da WhatsApp) atlanır (`SKIPPED`, `PUSH_SENT`); bildirim gidemediyse (cihaz yok, abonelik bitmiş,
  sunucuda anahtar yok) SMS yine gider. Push sunucusu geçici hata veriyorsa SMS 30 saniyelik aralıklarla bekler, en geç
  hatırlatma saatinden 10 dakika sonra gider. İşçi her turda önce bildirimleri işler, bu yüzden SMS çoğunlukla beklemez.
  Onay, 24 saat önceki hatırlatma ve iptal bilgisi her zamanki gibi SMS ile gider. Panelde "son 30 günde N SMS yerine
  yalnızca bildirim gitti" görünür; müşteri sayfası da 1 saat önceki hatırlatmanın bildirimle geleceğini söyler.

## Süper Admin paneli (/admin)

`http://localhost:5173/admin`. Ekranlar: **Dükkânlar** (durum kartları, arama, süzgeç, son ödemeler), **Abonelikler**
(ödemesi geciken, 14 gün içinde biten, pasif), **Ödemeler** (aylık tahsilat grafiği, aylık yinelenen gelir, liste),
**Planlar**, **Sıra ekranı** (salon TV'sinin çözünürlüğe göre görünümü, aşağıda), **Sistem** (kullanım, **müşteri doğrulama kodu** anahtarı, günlük randevu grafiği, bildirim işçisinin
sağlığı, işlem geçmişi). Bir dükkâna
tıklayınca ayrıntı açılır; adres satırında tutulur (`/admin?d=…`), geri tuşu çalışır.

**Sıra ekranı (salon TV'si) görünümü.** Profiller çözünürlüğe göre: her profil bir genişliğe kadar geçerli, son profil
"ve üstü" (varsayılan: Küçük ekran ≤1280, HD ≤1600, Full HD ≤2200, 2K / 4K). Her profilde koltuklar **alt alta** (her koltuk
bir satır; çok koltukta satırlar küçülüp ekrana sığar), **2 sütun** ya da **3 sütun**; yazı boyutu (%60–160); sıradakiler
sütununun genişliği; gösterilen sıradaki sayısı (sığmayanlar "+N kişi daha"); randevu QR kodu. Sağda gerçek salon ekranının
örnek verilerle önizlemesi (seçilen boyutta çizilip küçültülür; koltuk ve sıra sayısı seçilir). Altta dükkânlardaki TV'lerin
bildirdiği boyutlar ve hangi profile düştükleri ("Önizle"). Genişlik ekranın tarayıcıya bildirdiği CSS pikselidir (çoğu 4K
televizyon 1920 bildirir); TV her istekte `x-screen: 1920x1080` gönderir (`Device.screen`), tablet menüsündeki "Bağlı
ekranlar"da da görünür. Kayıt `PlatformSetting.boardLayout` (`src/board-layout.ts`); TV en geç 30 saniyede yeni görünüme
geçer. Ekran kısa da olsa (tarayıcı çubuğu, farklı en-boy oranı) yazı yüksekliğe göre küçülür, içerik taşmaz; dikey
duran ekranda sıradakiler koltukların altına geçer. Önizleme sayfası `/ekran?onizleme=1` (örnek veri, sunucuya istek atmaz).

**Hesap.** Süper Admin kayıt sayfasından değil, komutla açılır (şifre komut satırına değil ortam değişkenine yazılır):

```bash
ADMIN_EMAIL=yonetici@ornek.test ADMIN_PASSWORD='en-az-10-karakter' npm run admin    # aç ya da şifreyi değiştir
ADMIN_EMAIL=yonetici@ornek.test ADMIN_RESET_TOTP=1 npm run admin                     # telefon kaybolursa: doğrulamayı sıfırla
```

**Giriş iki adımlı.** Şifreden sonra telefondaki doğrulama uygulamasının (Google Authenticator, Microsoft
Authenticator…) 6 haneli kodu istenir. İlk girişte sayfa bir QR kodu gösterir, uygulamaya bir kez okutulur. Aynı kod
ikinci kez geçmez; 15 dakikada 5 hatalı şifre ya da 5 hatalı kod denemesinden sonra bekletilir. Oturum 8 saat, yalnızca
o sekmede tutulur; hesap kapatılırsa açık oturum da hemen düşer. Berber paneli girişine de deneme sınırı eklendi
(15 dakikada 10 hatalı şifre).

**Durumlar** her istekte tarihlerden hesaplanır (zamanlanmış görev beklenmez):

| Durum | Ne zaman | Online randevu |
| --- | --- | --- |
| Deneme | Deneme süresi sürüyor | Açık |
| Aktif | Ödenmiş dönem sürüyor | Açık |
| Ödeme gecikti | Dönem bitti, 7 günlük ek süre sürüyor | Açık |
| Pasif | Süre doldu ya da Süper Admin askıya aldı | Kapalı; alınmış randevular ve hatırlatmaları sürer |

**İşlemler** (hepsi işlem geçmişine yapanın adıyla yazılır, müşteri sayfası anında yenilenir):

- **Yeni dükkân aç:** ad, adres (addan önerilir, kullanılıyorsa boştaki numaralı öneri), sahibin adı ve e-postası,
  plan, deneme süresi. Sahibe geçici şifre bir kez gösterilir. Dükkân Pzt–Cmt 09:00–19:00 açık, Pazar kapalı başlar;
  sahibi çalışan olarak eklenir. Hizmetleri dükkân sahibi ekler.
- **Ödeme kaydet** (havale, nakit…): yeni dönem mevcut sürenin bittiği yerden başlar. Denemede ödeyen deneme günlerini
  kaybetmez; ödemesi gecikmiş dükkânın dönemi kaldığı yerden devam eder (aradaki günler bedava olmaz).
- **İade:** kayıt düşer; istenirse yalnızca en son ödemenin dönemi geri alınır. Parayı bankadan ayrıca iade edin.
- **Deneme süresi ver / Ek süre ver / Planı değiştir / Askıya al / Askıdan al / Yayından kaldır.**
- **Sahibe yeni geçici şifre:** eski şifre hemen geçersiz olur.

**Aylık SMS hakkı** (dükkân sayfası → SMS kullanımı → **Değiştir**):

- Her dükkânın her ay kullanabileceği SMS'i sen belirlersin: **Planın kotası** (`Plan.smsQuotaMonthly`) ya da
  **Bu dükkâna özel** bir sayı (`Shop.smsQuotaOverride`; 0 = hiç SMS). Özel sayı plan değişse de geçerli kalır.
  Değişiklik bu ay için de hemen geçerli olur ve geçmişe "Aylık SMS hakkı değişti: 150 SMS → 300 SMS" diye yazılır.
  Planı da özel hakkı da olmayan dükkânda sınır yoktur.
- **Hak bitince SMS durur:** işçi hatırlatma, onay ve iptal SMS'ini göndermez (`SKIPPED`, `SMS_QUOTA`; işçi
  penceresine "dükkânın bu ayki SMS hakkı bitti" yazar). **Doğrulama kodları her zaman gider** (yoksa müşteri online
  randevu alamaz) ama SMS ile gidenler hakka sayılır. Bildirim (Web Push) ve WhatsApp (WhatsApp'tan giden doğrulama
  kodları dahil) hakka girmez, gitmeye devam eder.
- **Aynı anda gönderimde hak aşılmaz:** işçi her SMS'i göndermeden önce dükkân başına kilitle (`pg_advisory_xact_lock`)
  haktan düşer; gönderim başarısız olursa düşülen SMS geri bırakılır (`src/sms-quota.ts`, `src/notify/worker.ts`).
- **Berber paneli:** sahibe hak %80'i geçince "N SMS kaldı", bitince kırmızı "SMS hakkın bitti" uyarısı; Ayarlar →
  Müşteri bildirimleri'nde "Bu ayki SMS hakkı: 120 / 150 kullanıldı".

**SMS kullanımı** (dükkân sayfasında, platform saatine göre bu ay):

- **Hakka sayılan:** hatırlatma (24 saat ve 1 saat önce), onay ve iptal SMS'leri, uzun mesaj kaç SMS tuttuysa o kadar
  (155 karakteri geçen mesaj 2–3 SMS; işçi gönderirken `NotificationJob.smsParts`'a yazar, eski kayıtlar 1 sayılır),
  ve müşteri telefonunu doğrularken SMS ile giden **doğrulama kodları**. WhatsApp (WhatsApp'tan giden kodlar dahil) ve
  ücretsiz bildirim kotaya girmez, ayrıca gösterilir; "1 saat önceki SMS'i gönderme" ayarıyla gönderilmeyen SMS sayısı da yazar.
- **Hakla karşılaştırma:** doluluk çubuğu hakkın %80'ine kadar yeşil, sonra sarı, hak dolunca kırmızı; durum ayrıca
  yazıyla ("33 SMS kaldı", "Hak bitti: hatırlatma ve onay SMS'i gönderilmiyor"); hakkın nereden geldiği ("Ekip
  planından" / "bu dükkâna özel"); hak bittiği için gönderilmeyen SMS sayısı.
- **Tahmin:** ayın en az %10'u geçtiyse, bu hızla hakkın biteceği gün ya da ay sonundaki toplam.
- **Son 6 ay** grafiği (hak kesik çizgiyle); "Tablo olarak göster" ile sayılar.
- Örnek dükkânlar (`npm run seed:dukkanlar`) önceki aylarla birlikte SMS geçmişi alır; daha önce kurulmuş veritabanında
  da bir kez eklenir.
- **Dükkânlar listesinde:** "Bu ay SMS" sütunu (kullanılan / hak, "özel" işareti, ince doluluk çizgisi; "Dolmak üzere" ya da
  "Bitti" işareti). "Bu ay SMS hakkı" süzgeci: Dolmak üzere (n) / Bitti (n); sayılar arama ve durum süzgecine
  göre. Kotayı aşan ya da dolmak üzere olan dükkân varsa listenin üstünde uyarı satırı çıkar, "Bu dükkânları göster"
  ikisini birden en sıkışığı üstte listeler. Liste tek bir toplu sorguyla sayar (`smsUsedThisMonth`); durum kuralı
  (`smsLevel`: %80'e kadar rahat, %80–100 dolmak üzere, üstü aşıldı) dükkân sayfasıyla ortaktır. Planı olmayan dükkân
  süzgece girmez.

Berber panelinin üstünde abonelik uyarısı çıkar: deneme 7 günden az kaldıysa, ödeme geciktiyse ya da pasifse.
Kart ile otomatik tahsilat (iyzico, PayTR vb.) henüz yok; ödemeler elle kaydedilir. `Payment` tablosu sağlayıcı kodu ve
işlem numarasıyla (tekrar gelen bildirim tek kayıt) buna hazırdır.

## Uç noktalar

Müşteri (PWA), ön ek `/public`:

| Yöntem | Yol | Ne yapar |
| --- | --- | --- |
| GET | `/public/shops/:slug` | Dükkân, hizmetler, çalışanlar, `bookingOpen`, `whatsapp` (müşteriye WhatsApp seçeneği gösterilsin mi) |
| GET | `/public/shops/:slug/slots?date=YYYY-AA-GG&serviceId=…&staffId=…` | Boş saatler; `staffId` yoksa "fark etmez" |
| GET | `/public/shops/:slug/days?from=YYYY-AA-GG&count=14&serviceId=…&staffId=…` | Gün şeridi: her gün `OPEN` / `FULL` / `CLOSED` ve boş saat sayısı |
| GET | `/public/shops/:slug/manifest.webmanifest` | Dükkâna özel ana ekran manifesti |
| GET | `/public/logos/:id` | Dükkân logosu (bir yıl önbellekte tutulabilir; adres her yüklemede değişir) |
| GET | `/public/q/:shortCode` | QR kısa kodundan dükkânın güncel slug'ı |
| GET | `/public/shops/:slug/stream` | Boş saatler değişince haber (SSE) |
| POST | `/public/shops/:slug/customer` `{ name, phone, channel? }` | Kod kapalıyken: ad ve telefonla müşteri belirteci (kod gitmez). Kod açıksa `409 VERIFICATION_REQUIRED` |
| POST | `/public/shops/:slug/otp` `{ phone, channel? }` | Kod açıkken: 6 haneli kod gönderir; `channel: "WHATSAPP"` ise WhatsApp'tan (olmazsa SMS). Yanıtta `channel`, `fallback`. Kod kapalıysa `409 VERIFICATION_OFF` |
| POST | `/public/shops/:slug/otp/verify` `{ phone, code, name? }` | Kodu doğrular, müşteri belirteci verir (ilk gelişte isim gerekir); `customer.notifyChannel` |
| POST | `/public/shops/:slug/appointments` `{ serviceId, staffId?, startsAt, note?, notifyChannel? }` | Randevu alır. `Authorization: Bearer <müşteri belirteci>`. Yanıtta `notifyChannel` |
| GET | `/public/appointments/:manageToken` | SMS bağlantısından randevuyu gösterir; `messages: { channel, whatsapp }` |
| POST | `/public/appointments/:manageToken/cancel` | SMS bağlantısından iptal eder |
| POST | `/public/appointments/:manageToken/channel` `{ channel }` | Mesajlar WhatsApp'tan mı SMS'ten mi gelsin (`WHATSAPP_OFF`: dükkân yalnızca SMS) |
| GET | `/public/appointments/:manageToken/manifest.webmanifest` | iPhone: ana ekrana eklenen simge bu randevunun sayfasını açar |
| GET | `/public/appointments/:manageToken/calendar.ics` | Takvim dosyası (iPhone "Takvime Ekle", bilgisayar takvimi) |
| GET | `/public/push/key` | Bildirim için sunucunun açık anahtarı (yoksa `null`) |
| GET | `/public/appointments/:manageToken/push?endpoint=` | Bu cihaz bu müşteri için açık mı |
| POST | `/public/appointments/:manageToken/push` `{ endpoint, keys: { p256dh, auth } }` | Bildirimi aç (`PUSH_HOST_NOT_ALLOWED`, `INVALID_SUBSCRIPTION`, `PUSH_DISABLED`) |
| POST | `/public/appointments/:manageToken/push/off` `{ endpoint }` | Bu cihazda kapat |
| POST | `/public/push/renew` `{ oldEndpoint, subscription }` | Tarayıcı aboneliği yeniledi (service worker) |

Berber paneli:

| Yöntem | Yol | Kim |
| --- | --- | --- |
| POST | `/auth/login` `{ email, password }` | Herkes → panel belirteci (12 saat) |
| GET | `/panel/me` | Sahip, çalışan |
| GET | `/panel/appointments?date=` | Sahip, çalışan (canlı ekran listesi, her satırda geçerli butonlar) |
| PATCH | `/panel/appointments/:id/status` `{ action, revision, completeCurrent? }` | Sahip, çalışan |
| POST | `/panel/appointments/:id/undo` `{ revision }` | Sahip, çalışan |
| POST | `/panel/time-blocks` `{ start, end, staffId?, kind?, reason?, allDay?, policy? }` | Yalnızca sahip |
| POST | `/panel/time-blocks/reopen` `{ start, end, staffId? }` | Yalnızca sahip |
| PUT | `/panel/weekdays/:1-7` `{ isOpen, staffId?, policy? }` | Yalnızca sahip |
| PUT | `/panel/hours` `{ days: [{ weekday, isOpen, intervals: [{ startMin, endMin }] }], policy? }` | Dükkânın haftalık saatleri; dışında kalan randevu varsa `409 HAS_APPOINTMENTS`. Yalnızca sahip |
| GET | `/panel/calendar?from=YYYY-AA-GG&days=7` | Sahip, çalışan (haftalık mesai, kapatmalar, randevular, yaklaşan kapatmalar) |
| DELETE | `/panel/time-blocks/:id` | Yalnızca sahip ("Geri aç") |
| POST | `/panel/me/password` `{ currentPassword, newPassword }` | Sahip, çalışan (geçici şifreyle de) |
| GET | `/panel/catalog` | Sahip, çalışan: hizmetler, çalışanlar, plan sınırı |
| POST / PATCH / DELETE | `/panel/services`, `/panel/services/:id` `{ name, durationMin, priceMinor, isActive, staffIds }` | Yalnızca sahip (`staffIds: null` = herkes) |
| PUT | `/panel/services/order`, `/panel/staff/order` `{ ids }` | Yalnızca sahip |
| POST / PATCH / DELETE | `/panel/staff`, `/panel/staff/:id` `{ name, color, isActive, serviceIds, policy? }` | Yalnızca sahip (pasife alırken `policy`: `REJECT` → 409 ve randevu listesi, `CANCEL_AND_NOTIFY`) |
| PUT / DELETE | `/panel/staff/:id/account` `{ email }` | Yalnızca sahip: çalışanın panel girişi (geçici şifre döner) / kapat |
| GET | `/panel/settings` | Sahip, çalışan: dükkân bilgileri, kurallar, kanal, eski adresler, kanal durumu, mesaj önizlemesi |
| PATCH | `/panel/settings` `{ name?, phone?, address?, location?: { latitude, longitude, mapsUrl? } \| null, bookingLeadMin?, bookingHorizonDays?, slotStepMin?, notifyChannels?, pushOnlyReminder1h? }` | Yalnızca sahip (`INVALID_LOCATION`, `MAPS_LINK_INVALID`) |
| PUT / DELETE | `/panel/settings/logo` (gövde: resmin kendisi, `Content-Type: image/png \| image/jpeg \| image/webp`) | Yalnızca sahip: logo yükle / kaldır (`LOGO_UNSUPPORTED`, `LOGO_TOO_LARGE`, `LOGO_DIMENSIONS`) |
| POST | `/panel/settings/location/resolve` `{ input }` | Yalnızca sahip: bağlantı ya da koordinat → `{ latitude, longitude, mapsUrl, name }`, kaydetmez (`MAPS_LINK_INVALID`, `LOCATION_NOT_FOUND`, `MAPS_LINK_UNREACHABLE`) |
| GET | `/panel/settings/slug-check?slug=` | Yalnızca sahip: `{ ok, problem?, suggestion?, ownAlias? }` |
| PUT | `/panel/settings/slug` `{ slug }` | Yalnızca sahip: eski adres yönlendirmeye geçer (`SLUG_TAKEN`, `INVALID_SLUG`) |

`POST /panel/time-blocks` iki biçimde: `{ start, end }` (ISO anlar) ya da dükkânın yerel takvimiyle `{ date, endDate?, startMin?, endMin? }`; saat verilmezse tam gün(ler). `policy`: `REJECT` (varsayılan; çakışma varsa 409 ve randevu listesi), `KEEP`, `CANCEL_AND_NOTIFY`.

Sıra ekranı (`Authorization: Bearer <cihaz belirteci>`; panel girişi de tezgâh tableti gibi kullanılabilir):

| Yöntem | Yol | Ne yapar |
| --- | --- | --- |
| POST | `/board/setup` `{ email, password, scope, name }` | Dükkân sahibi girişiyle bu cihazı ekran yapar → cihaz belirteci |
| POST | `/board/pairing` | TV: kodla eşleştirme başlatır → `{ code, token, expiresAt }` (10 dk) |
| GET | `/board/pairing` | TV: `PENDING` / `PAIRED` |
| POST | `/board/pairing/claim` `{ code, name }` | Tablet: TV'deki kodu girer |
| GET / DELETE | `/board/me` | Bu cihaz / bağlantısını kaldır |
| GET | `/board/devices`, POST `/board/devices/:id/revoke` | Tablet: bağlı ekranlar |
| GET | `/board` | Günün sırası: `inChair`, `queue` (tahmini saatlerle), `done`; tezgâhta ayrıca `services` (kim veriyor) |
| PATCH | `/board/appointments/:id/status` `{ action, revision, completeCurrent? }` | Tablet: Geldi / İşleme Al / Tamamla / Gelmedi |
| POST | `/board/appointments/:id/undo` `{ revision }` | Tablet: geri al |
| POST | `/board/appointments/:id/move` `{ staffId, revision }` | Tablet: gelmiş müşteriyi boş koltuğa al ve başlat |
| POST | `/board/walk-ins` `{ name, phone?, serviceId, staffId, start: now \| queue }` | Tablet: kapıdan gelen müşteri |
| POST | `/board/chairs` `{ name }` | Tablet: koltuk (çalışan) ekle |
| GET | `/board/stream` | Anlık güncellemeler (SSE) |

Süper Admin (`Authorization: Bearer <admin oturumu>`; hepsi sistem kullanıcısıyla, dükkânlar arası):

| Yöntem | Yol | Ne yapar |
| --- | --- | --- |
| POST | `/admin/auth/login` `{ email, password }` | Bilet (10 dk); ilk girişte `TOTP_SETUP` + QR adresi |
| POST | `/admin/auth/totp` `{ ticket, code }` | Doğrulama kodu → oturum (8 saat) |
| GET | `/admin/overview` | Durum sayıları, 7 günde biten denemeler, aylık yinelenen gelir, bu ay / geçen ay tahsilat |
| PUT | `/admin/shops/:id/sms-quota` `{ quota: sayı \| null }` | Aylık SMS hakkı: sayı = bu dükkâna özel, `null` = planın kotası |
| GET / POST | `/admin/shops?q&status&sms` | Dükkân listesi (`sms`: `warn`, `over`, `attention`; yanıtta bu ayki SMS ve `smsCounts`) / yeni dükkân (+ sahibin geçici şifresi) |
| GET | `/admin/slug-check?slug` ya da `?name` | Adres uygun mu, değilse öneri |
| GET / PATCH | `/admin/shops/:id` | Ayrıntı (abonelik, kullanım, ödemeler, geçmiş) / `{ isPublished }` |
| POST | `/admin/shops/:id/subscription` | `EXTEND_TRIAL` / `EXTEND_GRACE` `{ days }`, `SUSPEND` `{ reason }`, `RESUME`, `CHANGE_PLAN` `{ planId }` |
| POST | `/admin/shops/:id/payments` `{ months, amountMinor, method, planId?, paidAt?, invoiceNo?, note? }` | Elle ödeme |
| POST | `/admin/shops/:id/reset-owner-password` | Sahibe yeni geçici şifre |
| GET | `/admin/payments?status&q&from&to`, `/admin/revenue?months=12` | Ödemeler ve toplamlar, aylık tahsilat |
| POST | `/admin/payments/:id/refund` `{ reason, rollback }` | İade (dönemi geri alma yalnızca son ödemede) |
| GET / POST / PATCH | `/admin/plans`, `/admin/plans/:id` | Planlar |
| GET | `/admin/system`, `/admin/audit?shopId` | Kullanım, bildirim kuyruğu sağlığı, işlem geçmişi |
| GET / PUT | `/admin/settings` `{ phoneVerification }` | Platform ayarı: müşteriden doğrulama kodu istensin mi (işlem geçmişine yazılır) |
| GET / PUT | `/admin/board-layout` `{ profiles }` | Salon ekranı görünümü: çözünürlüğe göre profiller (GET: varsayılanlar ve TV'lerin bildirdiği boyutlar) |

Hatalar her zaman `{ "error": "KOD" }` biçimindedir: `VALIDATION` (400), `UNAUTHORIZED` (401), `FORBIDDEN` / `WRONG_SHOP` / `BOOKING_CLOSED` / `PASSWORD_CHANGE_REQUIRED` (403), `NOT_FOUND` (404), `SLOT_UNAVAILABLE` / `STALE_REVISION` / `ANOTHER_IN_PROGRESS` / `HAS_APPOINTMENTS` / `NOT_CANCELLABLE` / `STAFF_LIMIT` / `SERVICE_NEEDS_STAFF` / `SERVICE_NAME_TAKEN` / `SERVICE_IN_USE` / `STAFF_IN_USE` / `EMAIL_TAKEN` (409), `INVALID_TRANSITION` (422), `TOO_MANY_CODES` / `TOO_MANY_ATTEMPTS` (429, `Retry-After` başlığıyla), `SMS_UNAVAILABLE` (503: SMS bağlı değil, doğrulama kodu gönderilemedi).

## Sunucuya kurulum (canlı)

Tek bir küçük Linux sunucusu yeter (Oracle Cloud Always Free, Hetzner, Contabo…; Ubuntu 24.04, ARM ya da x86, en az
1 GB bellek). Her şey aynı makinede çalışır: PostgreSQL, API, bildirim işçisi ve önlerinde https'i kendisi alan Caddy.

**Kurulum ve güncelleme tek komut.** Sunucuya ssh ile bağlanıp:

```bash
curl -fsSL https://raw.githubusercontent.com/Nightwave1/randevu-app/main/deploy/kur.sh -o kur.sh && sudo bash kur.sh
```

Windows'ta `sunucu-kurulum.ps1` aynı işi yapar: ilk seferde sunucunun IP'sini ve SSH anahtarını sorar (`~/.ssh/config`
içine `randevu-sunucu` olarak yazar), sonra menüden kur / güncelle, durum, alan adı, SMS, Süper Admin seçilir.

İlk kurulumda sorulanlar: alan adı (boş bırakılırsa deneme için `<ip>.nip.io`), Süper Admin e-postası ve şifresi
(ekranda görünmez), isteğe bağlı Netgsm bilgileri. Betik:

- PostgreSQL, Node.js 22, Caddy kurar; belleği 2 GB'tan azsa 2 GB takas alanı açar.
- Kodu `/opt/randevu`'ya GitHub'dan çeker, `randevu` kullanıcısıyla çalıştırır.
- Veritabanı şifrelerini, `JWT_SECRET`'ı ve bildirim (VAPID) anahtarlarını sunucuda rastgele üretir, `/opt/randevu/.env`
  dosyasına yazar (izin 600). Hiçbiri ekrana yazılmaz.
- Boş veritabanına `deploy/sema.sql`'i (bütün migration'lar uygulanmış şema) yükler, ondan yeni migration'ları
  `psql` ile sırayla uygular. Kayıt Prisma'nın `_prisma_migrations` tablosuna, aynı biçimde yazılır
  (`npx prisma migrate deploy` da çalışır).
- `randevu-api` ve `randevu-isci` systemd servislerini açar (çökerse ya da sunucu yeniden başlarsa kendiliğinden kalkar).
- `/etc/caddy/Caddyfile`'ı `deploy/Caddyfile.sablon`'dan yazar: `/public/`, `/panel/`, `/auth/`, `/admin/`, `/board`,
  `/health` → API, geri kalan her adres `web/dist` (SPA). `TRUST_PROXY=loopback` ile API istemcinin gerçek adresini
  görür (giriş hız sınırları); dışarıdan gelen sahte `X-Forwarded-For` Caddy'de silinir.
- Güvenlik duvarında 80 / 443 kapalıysa (Oracle'ın Ubuntu imajı, ufw) sorup açar. Oracle'da ayrıca
  **Security List → Ingress** kuralı gerekir (80 ve 443, kaynak `0.0.0.0/0`).
- Her gece 03:30'da veritabanı yedeği: `/var/backups/randevu`, 14 gün.

Aynı komut sonraki çalışmalarda **günceller**: son sürümü çeker, paketleri kurar, sayfaları ayrı klasöre derleyip
bir anda yer değiştirir, yeni migration'ları uygular, servisleri yeniden başlatır. `.env`'ye dokunmaz.

```bash
sudo bash /opt/randevu/deploy/kur.sh                          # güncelle
sudo bash /opt/randevu/deploy/kur.sh --alan-adi ornek.com     # alan adını değiştir (QR'ları yeniden bas)
sudo bash /opt/randevu/deploy/kur.sh --sms                    # Netgsm bilgileri (boş bırakılırsa SMS kapanır)
sudo bash /opt/randevu/deploy/kur.sh --yonetici               # Süper Admin aç / şifre değiştir
sudo bash /opt/randevu/deploy/kur.sh --durum                  # servisler, son kayıtlar, yedekler
```

`SMS_PROVIDER=none` ile API ve işçi çalışır; hatırlatmalar yalnızca Web Push ile gider. Bu durumda Süper Admin müşteri
doğrulama kodunu açarsa kod isteği `503 SMS_UNAVAILABLE` döner (müşteriye "dükkânı arayın" yazar).

`deploy/sema.sql` geliştirici aracıyla üretilir: `deploy/sema-uret.sh <başvuru-veritabanı-adresi>`. Yeni migration
eklemek için yenilemek gerekmez; kurulum, dosyanın kapsadığından sonraki migration'ları kendisi uygular.

## Üç veritabanı kullanıcısı

| Ortam değişkeni | Kullanıcı | Ne için |
| --- | --- | --- |
| `DATABASE_URL` | `postgres` (tablo sahibi) | Yalnızca Prisma migration'ları |
| `APP_DATABASE_URL` | `berber_app` | API. RLS'e tabidir |
| `SYSTEM_DATABASE_URL` | `berber_system` | Giriş, SMS bağlantısı, bildirim işçisi, Süper Admin. RLS'i atlar |

Her bağlantı UTC oturumuyla açılır (`src/pg.ts`). Sunucunun saat dilimi farklıysa (Windows'ta genellikle
Europe/Istanbul) Prisma'nın bağdaştırıcısı zamanları kaydırarak saklardı. Eski bir veritabanını düzeltmek için
bir kez: `psql -U postgres -d berber -f prisma/raw/003_utc.sql` (kayıtları düzeltir, veritabanını UTC yapar;
ikinci kez çalıştırılırsa bir şey değiştirmez).

## Dosyalar

| Dosya | İçerik |
| --- | --- |
| `prisma/schema.prisma` | 20 model (Prisma 7) |
| `prisma/raw/001_constraints.sql`, `002_rls.sql`, `roles.sql` | Veritabanı kuralları, RLS, roller |
| `deploy/kur.sh`, `deploy/lib.sh`, `deploy/Caddyfile.sablon` | Sunucuya kurulum ve güncelleme (Caddy, systemd, yedek) |
| `deploy/sema.sql`, `deploy/sema-uret.sh` | Boş sunucu için şema anlık görüntüsü ve onu üreten araç |
| `prisma/raw/003_utc.sql` | Eski kurulumda kaymış saklanan zamanları düzeltir, veritabanını UTC yapar |
| `prisma/migrations/20261217000000_otp_kodlari` | Doğrulama kodu tablosu ve RLS kuralı |
| `src/tenant.ts`, `src/db.ts`, `src/pg.ts` | Kiracı bağlamı (`forShop`), veritabanı istemcileri (UTC oturum) |
| `src/availability.ts`, `src/queue.ts` | Müsaitlik ve canlı sıra mantığı |
| `src/calendar.service.ts`, `src/queue.service.ts` | Randevu, kapatma, iptal, durum değişikliği |
| `src/walkin.service.ts` | Tezgâh: kapıdan gelen müşteri, boş koltuğa alma, koltuk ekleme |
| `src/catalog.service.ts` | Hizmetler, fiyatlar, çalışanlar, panel girişi, şifre değiştirme |
| `src/settings.service.ts` | Dükkân ayarları, randevu kuralları, bildirim kanalı, adres değiştirme |
| `src/logo.ts`, `src/maps.ts` | Logo (tür ve ölçü denetimi, saklama), Google Haritalar bağlantısından konum |
| `src/push.service.ts`, `src/notify/push.ts` | Bildirim (Web Push): abonelik ve kuyruk; şifreli gönderim, izinli push sunucuları |
| `web/src/push.ts`, `web/src/PushCard.tsx`, `web/public/sw.js` | Müşteri sayfasında "Bildirimleri aç", bildirimi gösteren service worker |
| `scripts/vapid.ts` | Bildirim anahtarları (`npm run vapid -- --env`) |
| `prisma/migrations/20261217190000_web_push` | Aynı cihaz birden çok dükkân / müşteri için; son gönderim zamanı |
| `prisma/migrations/20261217223000_sms_yerine_bildirim` | Dükkân ayarı: bildirimi açık müşteriye 1 saat önceki SMS'i gönderme |
| `prisma/migrations/20261217230000_sms_parca` | Gönderilen SMS'in kaç parça tuttuğu (kota ve fatura) |
| `web/src/admin/SmsUsage.tsx` | Süper Admin → dükkân: SMS kullanımı, aylık SMS hakkı penceresi, tahmin, son 6 ay |
| `src/sms-quota.ts` | Aylık SMS hakkı: dükkâna özel ya da planın, durum kuralı, haktan düşülen SMS |
| `src/channels.ts` | Müşterinin mesaj kanalı (WhatsApp / SMS) ve bekleyen mesajları yeni kanala taşıma |
| `prisma/migrations/20261218120000_musteri_kanali` | Müşterinin seçtiği kanal, doğrulama kodunun gittiği kanal |
| `src/platform.ts` | Platform ayarları (müşteri doğrulama kodu açık / kapalı) |
| `prisma/migrations/20261218150000_platform_ayarlari` | Platform ayarları tablosu; doğrulama kodu kapalı başlar |
| `prisma/migrations/20261218100000_dukkan_sms_hakki` | Süper Admin'in dükkâna verdiği aylık SMS hakkı |
| `web/src/panel/Settings.tsx` | Ayarlar ekranı: bilgiler, bağlantı ve QR (PNG / SVG / masa kartı), kurallar, bildirimler |
| `src/api/` | Fastify uygulaması, kimlik doğrulama, doğrulama kodu, uç noktalar |
| `scripts/seed.ts`, `scripts/seed-admin.ts` | Deneme verisi; planlar ve örnek dükkânlar |
| `scripts/admin.ts` | Süper Admin hesabı (`npm run admin`) |
| `web/` | Müşteri sayfası (PWA), sıra ekranı (`web/src/board/`), berber paneli (`web/src/panel/`), Süper Admin (`web/src/admin/`) |
| `src/realtime.ts`, `src/api/device.ts`, `src/api/routes/board.ts` | Anlık güncelleme, ekran cihazları, sıra ekranı uç noktaları |
| `prisma/migrations/20261217100000_ekran_eslestirme` | TV eşleştirme tablosu |
| `src/notify/` | Bildirim işçisi (`worker.ts`, `main.ts`), gönderme kararı (`decide.ts`), mesaj metinleri (`templates.ts`), Netgsm ve WhatsApp (`providers.ts`), kısa bağlantı (`shortlink.ts`) |
| `prisma/migrations/20261217120000_bildirim_isci` | İşçi kilidi ve sağlayıcı mesaj numarası sütunları |
| `src/admin/` | Süper Admin: işlemler (`service.ts`), raporlar (`queries.ts`), abonelik tarihleri (`billing.ts`), doğrulama kodu (`totp.ts`), adres (`slug.ts`) |
| `src/api/routes/admin.ts`, `src/api/ratelimit.ts` | Süper Admin uç noktaları, deneme sınırı |
| `prisma/migrations/20261217140000_super_admin` | Kod tekrarını engelleme, elle ödeme alanları, rapor indeksleri |
| `prisma/migrations/20261217160000_gecici_sifre` | Geçici şifre işareti (ilk girişte değiştirilir) |

## Testler

```bash
npm test             # 36 birim test
npm run test:e2e     # 17 uçtan uca test (servisler + RLS)
npm run test:api     # 17 API testi
npm run test:board   # 12 sıra ekranı testi (anlık akış, kapıdan gelen, boş koltuğa alma, koltuk ekleme, TV görünüm profilleri)
npm run test:calendar # 8 takvim testi (yerel saatle kapatma, çakışma, geri aç, müşteri akışı, açılış / kapanış saatleri,
                     #   gece yarısından sonra kapanış)
npm run test:notify  # 10 bildirim testi (metinler, karar kuralları, Netgsm / WhatsApp istekleri, WhatsApp kodu; veritabanı gerekmez)
npm run test:worker  # 9 işçi testi (zamanında gönderim, atlama, erteleme, yeniden deneme, SMS'e düşme, iki işçi, telefonsuz müşteri)
npm run test:admin   # 8 Süper Admin testi (iki adımlı giriş, deneme sınırı, dükkân açma, ödeme / askı / iade, raporlar, SMS kullanımı ve kota,
                     #   müşteri doğrulama kodu anahtarı, sıra ekranı görünümü)
npm run test:catalog # 6 hizmet ve çalışan testi (geçici şifre, fiyat, plan sınırı, kim ne yapar, panel girişi, pasife alma)
npm run test:settings # 4 ayar testi (bilgiler ve telefon, kuralların boş saatlere etkisi, kanal, adres değiştirme ve yönlendirme)
npm run test:push    # 6 Web Push ve SMS hakkı testi (izinli sunucular, kuyruk, iki dükkân ve RLS; mesaj sahte push sunucusunda
                     #   çözülür, VAPID imzası doğrulanır; "1 saat önceki SMS'i gönderme"; hak bitince SMS durur, bildirim gider,
                     #   aynı anda 6 SMS hakkı aşamaz, başarısız gönderim hakkı geri bırakır, panel uyarısı)
npm run test:whatsapp # 8 kanal seçimi testi (kod WhatsApp'tan ve hakka sayılmaz, gidemezse SMS, iki kod, yalnızca SMS
                     #   dükkânı, onayda / randevu sayfasında kanal değişince bekleyen mesajlar, dükkân ayarı, iptal, sayaç)
npm run test:kodsuz  # 6 kodsuz randevu testi (kod kapalıyken kod yolu kapalı, ad ve telefonla randevu, isim kuralı,
                     #   en fazla 3 bekleyen randevu, adres başına sınır, kod açılınca kodsuz oturum reddedilir)
npm run test:konum   # 7 logo, konum ve takvim dosyası testi (resim türü / ölçüsü, bağlantı okuma, logo yükle / değiştir / kaldır,
                     #   RLS, kısa bağlantı ve çerez onayı, Google dışı reddedilir, konum kaydet / kaldır, .ics)
```

`test:e2e`, `test:api`, `test:board`, `test:calendar`, `test:worker`, `test:admin`, `test:catalog`, `test:settings`, `test:push`, `test:whatsapp`, `test:kodsuz` ve `test:konum` için `APP_DATABASE_URL` ve `SYSTEM_DATABASE_URL` test veritabanını göstermelidir.
