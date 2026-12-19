/**
 * Deneme verisi: "berber-mehmet" dükkânı, iki çalışan, dört hizmet, haftalık mesai ve giriş hesapları.
 *
 *   npm run seed            dükkân yoksa oluşturur
 *   npm run seed -- --reset dükkânı silip baştan oluşturur (randevuları da siler)
 *   npm run seed:sira       şu anın çevresine örnek randevular ekler (canlı sıra ekranını denemek için);
 *                           tekrar çalıştırılırsa bugünkü örnek randevular silinip yeniden kurulur
 *
 * Dükkânı Süper Admin açar (berber_system); içeriği dükkân sahibi kendi bağlamında doldurur (berber_app).
 * İsimler, fiyatlar ve şifreler örnektir; yalnızca kendi bilgisayarında denemek içindir.
 */
import 'dotenv/config';
import { createClients } from '../src/db';
import { forShop } from '../src/tenant';
import { hashPassword } from '../src/api/auth';
import { dayBounds, localDateOf } from '../src/availability';

const SLUG = 'berber-mehmet';
const DEMO_PHONE_PREFIX = '+905550001'; // örnek müşteriler: +905550001000 …
const { app, system } = createClients();
const withQueue = process.argv.includes('--sira');

try {
  const existing = await system.shop.findUnique({ where: { slug: SLUG } });
  if (existing && process.argv.includes('--reset')) {
    await system.shop.delete({ where: { id: existing.id } });
    console.log('Eski deneme dükkânı silindi.');
  } else if (existing && withQueue) {
    await seedToday(existing.id);
    process.exit(0);
  } else if (existing) {
    console.log(`"${SLUG}" zaten var. Baştan kurmak için: npm run seed -- --reset   ·   bugünün örnek sırası için: npm run seed:sira`);
    process.exit(0);
  }

  const shop = await system.shop.create({
    data: {
      slug: SLUG,
      shortCode: 'K7M2QX',
      name: 'Berber Mehmet',
      phone: '+905550000000',
      address: '[Adres]',
      subscription: { create: { status: 'TRIAL', trialEndsAt: new Date(Date.now() + 14 * 24 * 3600_000) } },
    },
  });

  const db = forShop(app, shop.id);
  const [ownerHash, staffHash] = await Promise.all([hashPassword('mehmet123'), hashPassword('emre12345')]);

  await db.run(async (tx) => {
    const owner = await tx.user.create({ data: { shopId: shop.id, email: 'mehmet@ornek.test', passwordHash: ownerHash, name: 'Mehmet', role: 'OWNER' } });
    const staffUser = await tx.user.create({ data: { shopId: shop.id, email: 'emre@ornek.test', passwordHash: staffHash, name: 'Emre', role: 'STAFF' } });
    const mehmet = await tx.staff.create({ data: { shopId: shop.id, name: 'Mehmet', userId: owner.id, color: '#1E7A70', sortOrder: 1 } });
    const emre = await tx.staff.create({ data: { shopId: shop.id, name: 'Emre', userId: staffUser.id, color: '#6FA6F8', sortOrder: 2 } });

    const services = [
      { name: 'Saç kesimi', durationMin: 30, priceMinor: 40000, sortOrder: 1 },
      { name: 'Sakal', durationMin: 20, priceMinor: 20000, sortOrder: 2 },
      { name: 'Saç ve sakal', durationMin: 45, priceMinor: 55000, sortOrder: 3 },
      { name: 'Saç boyama', durationMin: 60, priceMinor: 90000, sortOrder: 4 },
    ];
    for (const s of services) {
      const service = await tx.service.create({ data: { shopId: shop.id, ...s } });
      // Saç boyamayı yalnızca Emre yapar; diğer hizmetlerde eşleme yok, ikisi de yapar.
      if (s.name === 'Saç boyama') await tx.staffService.create({ data: { shopId: shop.id, staffId: emre.id, serviceId: service.id } });
    }

    // Pazartesi–Cuma 09:00–19:00 (12:30–13:30 öğle arası), Cumartesi 10:00–18:00, Pazar kapalı
    for (let weekday = 1; weekday <= 7; weekday++) {
      const intervals =
        weekday <= 5
          ? [
              { startMin: 9 * 60, endMin: 12 * 60 + 30 },
              { startMin: 13 * 60 + 30, endMin: 19 * 60 },
            ]
          : [{ startMin: weekday === 6 ? 10 * 60 : 9 * 60, endMin: weekday === 6 ? 18 * 60 : 19 * 60 }];
      await tx.workingDay.create({ data: { shopId: shop.id, weekday, isOpen: weekday !== 7, intervals: { create: intervals } } });
    }
    void mehmet;
  });

  if (withQueue) await seedToday(shop.id);

  console.log(`
Deneme dükkânı hazır: ${shop.name}
  Müşteri sayfası        : http://localhost:5173/${SLUG}   (npm run web)
  QR kısa bağlantısı     : http://localhost:5173/q/${shop.shortCode}
  API verisi             : http://localhost:${process.env.PORT ?? 3000}/public/shops/${SLUG}
  Dükkân sahibi girişi   : mehmet@ornek.test  /  mehmet123
  Çalışan girişi         : emre@ornek.test    /  emre12345
  Berber paneli          : http://localhost:5173/panel   (takvim ve tatil ayarları)
  Canlı sıra ekranı      : http://localhost:5173/ekran   (bugünün örnek sırası: npm run seed:sira)
`);
} finally {
  await Promise.all([app.$disconnect(), system.$disconnect()]);
}

/**
 * Örnek sıra, şu anın çevresine kurulur (günün hangi saatinde çalıştırılırsa çalıştırılsın ekran dolu görünsün):
 * son 3 saatte bitenler "Tamamlandı" (biri "Gelmedi"), Emre'nin koltuğunda süren bir işlem, yarım saat içinde
 * başlayacak olan "Geldi", sonraki 3 saattekiler "Bekleniyor". Mehmet'in koltuğu boş: sıradakini tabletten
 * "Geldi" → "İşleme Al" ile koltuğa alıp TV'de değişimi görmek için.
 * Bugünün dışına taşan (gece yarısını geçen) randevular atlanır. Örnek müşteriler dışındaki bir randevuyla aynı
 * çalışanda çakışan da atlanır (veritabanı kısıtı çakışmaya zaten izin vermez).
 */
async function seedToday(shopId: string) {
  const NAMES = [
    'Ahmet Yılmaz', 'Burak Demir', 'Can Kılıç', 'Deniz Arslan', 'Emir Şahin', 'Furkan Çelik', 'Gökhan Aydın', 'Hakan Öztürk',
    'İlker Koç', 'Kerem Aslan', 'Mert Doğan', 'Onur Kaya', 'Serkan Yıldız', 'Tolga Erdem', 'Umut Polat', 'Volkan Kurt', 'Yusuf Özdemir', 'Barış Çetin',
  ];
  // [çalışan sırası, şu andan kaç dakika sonra (eksi: önce), hizmet adı, müşteri, gelmedi mi]
  const PLAN: [number, number, string, string, boolean?][] = [
    [0, -170, 'Saç kesimi', 'Deniz Arslan'],
    [0, -130, 'Saç ve sakal', 'Emir Şahin'],
    [0, -75, 'Sakal', 'Furkan Çelik', true],
    [0, -50, 'Saç kesimi', 'Gökhan Aydın'],
    [0, 35, 'Saç kesimi', 'Ahmet Yılmaz'],
    [0, 70, 'Saç ve sakal', 'Burak Demir'],
    [0, 120, 'Saç kesimi', 'Onur Kaya'],
    [0, 155, 'Sakal', 'İlker Koç'],
    [0, 180, 'Saç kesimi', 'Kerem Aslan'],
    [1, -160, 'Saç boyama', 'Mert Doğan'],
    [1, -90, 'Saç kesimi', 'Hakan Öztürk'],
    [1, -20, 'Saç ve sakal', 'Serkan Yıldız'],
    [1, 30, 'Saç kesimi', 'Tolga Erdem'],
    [1, 65, 'Saç boyama', 'Umut Polat'],
    [1, 130, 'Saç kesimi', 'Can Kılıç'],
    [1, 165, 'Sakal', 'Volkan Kurt'],
    [1, 190, 'Saç kesimi', 'Yusuf Özdemir'],
  ];
  const db = forShop(app, shopId);
  const n = await db.run(async (tx) => {
    const shop = await tx.shop.findUniqueOrThrow({ where: { id: shopId } });
    const tz = shop.timezone;
    const now = Date.now();
    const anchor = Math.floor(now / 300_000) * 300_000; // 5 dakikaya yuvarlanmış "şimdi"
    const today = localDateOf(now, tz);
    const { start, end } = dayBounds(today, tz);
    const staff = await tx.staff.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] });
    const services = new Map((await tx.service.findMany({ where: { isActive: true } })).map((s) => [s.name, s]));
    if (staff.length === 0 || services.size === 0) throw new Error('Önce çalışan ve hizmet olmalı');

    const customers = new Map<string, { id: string }>();
    for (const [i, name] of NAMES.entries()) {
      const phone = `${DEMO_PHONE_PREFIX}${String(i).padStart(3, '0')}`;
      customers.set(name, await tx.customer.upsert({ where: { shopId_phone: { shopId, phone } }, update: {}, create: { shopId, name, phone, phoneVerifiedAt: new Date() } }));
    }
    const sampleIds = [...customers.values()].map((c) => c.id);
    await tx.appointment.deleteMany({ where: { customerId: { in: sampleIds }, startsAt: { gte: new Date(start), lt: new Date(end) } } });

    const inProgress = new Set<string>();
    let created = 0;
    for (const [k, [si, offsetMin, serviceName, customerName, noShow]] of PLAN.entries()) {
      const member = staff[si % staff.length];
      const service = services.get(serviceName) ?? [...services.values()][0];
      const startsAt = anchor + offsetMin * 60_000;
      const endsAt = startsAt + service.durationMin * 60_000;
      if (startsAt < start || endsAt > end) continue; // bugünün dışı
      // Gerçek (örnek olmayan) bir randevuyla çakışıyorsa atla
      const clash = await tx.appointment.findFirst({
        where: {
          staffId: member.id,
          customerId: { notIn: sampleIds },
          status: { notIn: ['CANCELED', 'NO_SHOW'] },
          startsAt: { lt: new Date(endsAt) },
          endsAt: { gt: new Date(startsAt) },
        },
        select: { id: true },
      });
      if (clash) continue;
      let status: 'BOOKED' | 'CHECKED_IN' | 'IN_PROGRESS' | 'COMPLETED' | 'NO_SHOW' = 'BOOKED';
      if (endsAt <= now) status = noShow ? 'NO_SHOW' : 'COMPLETED';
      else if (startsAt <= now && !inProgress.has(member.id)) status = 'IN_PROGRESS';
      else if (startsAt - now <= 30 * 60_000 && startsAt > now) status = 'CHECKED_IN';
      if (status === 'IN_PROGRESS') inProgress.add(member.id);
      await tx.appointment.create({
        data: {
          shopId,
          staffId: member.id,
          serviceId: service.id,
          customerId: customers.get(customerName)!.id,
          startsAt: new Date(startsAt),
          endsAt: new Date(endsAt),
          status,
          source: k % 5 === 4 ? 'WALK_IN' : 'ONLINE',
          serviceName: service.name,
          durationMin: service.durationMin,
          priceMinor: service.priceMinor,
          note: customerName === 'Burak Demir' ? 'Yanlar kısa olsun' : null,
          checkedInAt: status === 'BOOKED' || status === 'NO_SHOW' ? null : new Date(Math.min(now, startsAt)),
          startedAt: status === 'IN_PROGRESS' || status === 'COMPLETED' ? new Date(startsAt) : null,
          completedAt: status === 'COMPLETED' ? new Date(endsAt) : null,
        },
      });
      created++;
    }
    await tx.$executeRaw`SELECT pg_notify('realtime', ${JSON.stringify({ shopId, type: 'resync' })})`;
    return created;
  });
  console.log(`Şu anın çevresine ${n} örnek randevu kuruldu (örnek müşteriler ${DEMO_PHONE_PREFIX}… numaralı).`);
}
